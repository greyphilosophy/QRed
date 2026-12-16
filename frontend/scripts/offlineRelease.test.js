import { createHash, generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CompactSign } from "jose";
import { afterEach, expect, it } from "vitest";
import { trustRelease } from "../src/mdoc/mobileTrustData.js";
import mirrors from "../src/registry/statusMirrors.json" with { type: "json" };
import { pinLaunchAssets } from "./launchIntegrity.mjs";
import { publicRegistryPaths, registryIndex } from "./publicRegistries.mjs";
import { packageOfflineRelease, verifyIndex } from "./offlineRelease.mjs";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const commit = "a".repeat(40);
let temp;
afterEach(() => { if (temp) rmSync(temp, { recursive: true, force: true }); });

function stage() {
  temp = mkdtempSync(join(tmpdir(), "qred-pack-"));
  const build = join(temp, "build");
  for (const path of publicRegistryPaths) cpSync(join(src, path), join(build, path));
  writeFileSync(join(build, "build-info.json"), JSON.stringify({ commit }));
  const index = registryIndex(commit);
  writeFileSync(join(build, "registry/qred-registry.json"), JSON.stringify(index, null, 2) + "\n");
  return { build, index };
}

it("covers the seven independent directories and their exact source metadata, signatures and notices", () => {
  const { build, index } = stage();
  expect(index.sources.map(s => s.id).sort()).toEqual(["crl", "dotgov", "fdic", "ror", "state-mdl", "universal-verify", "vci"]);
  const files = index.sources.flatMap(s => s.files);
  expect(files).toHaveLength(16);
  expect(new Set(files.map(f => f.path))).toEqual(new Set(publicRegistryPaths));
  for (const file of files) {
    const bytes = readFileSync(join(src, file.path));
    expect(file.bytes).toBe(bytes.length);
    expect(file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  }
  expect(JSON.parse(verifyIndex(build, commit))).toEqual(index);
  expect(() => verifyIndex(build, "b".repeat(40))).toThrow();
  const changed = structuredClone(index);
  changed.audit.records[0].source = "https://example.org/changed";
  const indexPath = join(build, "registry/qred-registry.json");
  writeFileSync(indexPath, JSON.stringify(changed, null, 2) + "\n");
  expect(() => verifyIndex(build, commit)).toThrow(/Unexpected registry index/);
  writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n");
  const path = join(build, "registry/fdic/domains.json");
  writeFileSync(path, "{}");
  expect(() => verifyIndex(build, commit)).toThrow(/differs/);
  // An attacker could edit both the directory and its own copy of the index.
  writeFileSync(join(build, "registry/qred-registry.json"), JSON.stringify(registryIndex(commit, build), null, 2) + "\n");
  expect(() => verifyIndex(build, commit)).toThrow(/Unexpected registry index/);
  rmSync(path);
  expect(() => registryIndex(commit, build)).toThrow();
});

it("requires public evidence before publishing a changed issuer list or mirror", () => {
  const hash = trustRelease.sha256;
  const mirror = mirrors[0];
  try {
    trustRelease.sha256 = "0".repeat(64);
    expect(() => registryIndex(commit)).toThrow(/Review the new Universal Verify/);
    trustRelease.sha256 = hash;
    mirrors[0] = { ...mirror, publish: { ...mirror.publish, didDocument: "mailto:issuer@example.org" } };
    expect(() => registryIndex(commit)).toThrow(/HTTPS evidence/);
    mirrors[0] = { ...mirror, keyCheckedAt: undefined };
    expect(() => registryIndex(commit)).toThrow(/Missing public evidence/);
  } finally {
    trustRelease.sha256 = hash;
    mirrors[0] = mirror;
  }
});

function stageApp() {
  const { build } = stage();
  const out = join(temp, "out");
  mkdirSync(join(build, "app"));
  for (const path of ["index.html", "app/index.html", "verify.htm", "sw.js", "_worker.js", "legal.css",
    "registry/account-issuers.json", "security.html", "THIRD-PARTY-NOTICES.txt"]) writeFileSync(join(build, path), path);
  return { build, out };
}

it("separates the public archive from the verifier, local records and server-only code", async () => {
  const { build, out } = stageApp();
  await packageOfflineRelease(build, out, commit, null);
  const unpack = name => execFileSync("tar", ["-tzf", join(out, name)], { encoding: "utf8" }).trim().split("\n");
  const app = unpack("qred-offline.tar.gz"), registry = unpack("qred-registries.tar.gz");
  expect(app).toEqual(expect.arrayContaining(["LICENSE", "index.html", "sw.js", "registry/account-issuers.json", ...publicRegistryPaths]));
  expect(app).not.toContain("_worker.js");
  expect(registry.sort()).toEqual(["LICENSE", "security.html", "legal.css", "registry/qred-registry.json", ...publicRegistryPaths].sort());
  expect(readFileSync(join(out, "qred-registry.json"), "utf8")).toBe(verifyIndex(build, commit));
  writeFileSync(join(build, "registry/unreviewed.json"), "{}");
  await expect(packageOfflineRelease(build, out, commit, null)).rejects.toThrow(/Unexpected registry/);
});

it("packages only an independently pinned issuer list and keeps it out of the public directory archive", async () => {
  const { build, out } = stageApp();
  const { privateKey, publicKey } = generateKeyPairSync("ml-dsa-65");
  const pin = { kid: "board", jwk: publicKey.export({ format: "jwk" }) };
  const config = { authority: "fictional", minimumVersion: 3, anchors: [pin] };
  const snapshot = { schema: 3, authority: "fictional", version: 3, issuedAt: "2026-01-01T00:00:00Z", issuers: [] };
  const token = await new CompactSign(new TextEncoder().encode(JSON.stringify(snapshot)))
    .setProtectedHeader({ alg: "ML-DSA-65", typ: "qred-issuer-registry+jws", kid: pin.kid }).sign(privateKey);
  const path = "registry/issuers.jws";
  const pack = policy => packageOfflineRelease(build, out, commit, policy);
  writeFileSync(join(build, path), token);
  await pack(config);
  expect(execFileSync("tar", ["-xOzf", join(out, "qred-offline.tar.gz"), path], { encoding: "utf8" })).toBe(token);
  const sources = execFileSync("tar", ["-tzf", join(out, "qred-registries.tar.gz")], { encoding: "utf8" });
  expect(sources).not.toContain(path);
  expect(readFileSync(join(out, "qred-registry.json"), "utf8")).toBe(verifyIndex(build, commit));
  await expect(pack(null)).rejects.toThrow(/Unexpected registry/);
  await expect(pack({ ...config, minimumVersion: 4 })).rejects.toThrow(/authority or version/);
  await expect(pack({ ...config, authority: "different" })).rejects.toThrow(/authority or version/);
  const [head, body, proof] = token.split(".");
  writeFileSync(join(build, path), [head, body, (proof[0] === "A" ? "B" : "A") + proof.slice(1)].join("."));
  await expect(pack(config)).rejects.toThrow(/signature/);
  rmSync(join(build, path));
  await expect(pack(config)).rejects.toThrow(/Missing/);
});

it("pins launch scripts, styles and preloads and rejects an unknown generated entry", () => {
  const html = '<link rel="manifest" href="/manifest.json"><script type="module" src="/assets/start.js"></script>' +
    '<link rel="modulepreload" href="/assets/data.js"><link rel="stylesheet" href="/assets/home.css">';
  const result = pinLaunchAssets(html, path => "digest-" + path);
  expect(result.match(/integrity="digest-\/assets\/[^"]+"/g)).toEqual([
    'integrity="digest-/assets/start.js"', 'integrity="digest-/assets/data.js"', 'integrity="digest-/assets/home.css"',
  ]);
  expect(() => pinLaunchAssets(html.replace("/assets/start.js", "https://example.org/entry.js"), () => "")).toThrow();
  expect(() => pinLaunchAssets("<title>Missing</title>", () => "")).toThrow();
});

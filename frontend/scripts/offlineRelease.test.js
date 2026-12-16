import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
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
  const path = join(build, "registry/fdic/domains.json");
  writeFileSync(path, "{}");
  expect(() => verifyIndex(build, commit)).toThrow(/differs/);
  // An attacker could edit both the directory and its own copy of the index.
  writeFileSync(join(build, "registry/qred-registry.json"), JSON.stringify(registryIndex(commit, build), null, 2) + "\n");
  expect(() => verifyIndex(build, commit)).toThrow(/Unexpected registry index/);
  rmSync(path);
  expect(() => registryIndex(commit, build)).toThrow();
});

it("separates the public archive from the verifier, local records and server-only code", async () => {
  const { build } = stage();
  const out = join(temp, "out");
  mkdirSync(join(build, "app"));
  for (const path of ["index.html", "app/index.html", "verify.htm", "sw.js", "_worker.js", "legal.css",
    "registry/account-issuers.json", "security.html", "THIRD-PARTY-NOTICES.txt"]) writeFileSync(join(build, path), path);
  await packageOfflineRelease(build, out, commit);
  const unpack = name => execFileSync("tar", ["-tzf", join(out, name)], { encoding: "utf8" }).trim().split("\n");
  const app = unpack("qred-offline.tar.gz"), registry = unpack("qred-registries.tar.gz");
  expect(app).toEqual(expect.arrayContaining(["LICENSE", "index.html", "sw.js", "registry/account-issuers.json", ...publicRegistryPaths]));
  expect(app).not.toContain("_worker.js");
  expect(registry.sort()).toEqual(["LICENSE", "security.html", "legal.css", "registry/qred-registry.json", ...publicRegistryPaths].sort());
  expect(readFileSync(join(out, "qred-registry.json"), "utf8")).toBe(verifyIndex(build, commit));
  writeFileSync(join(build, "registry/unreviewed.json"), "{}");
  await expect(packageOfflineRelease(build, out, commit)).rejects.toThrow(/Unexpected registry/);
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

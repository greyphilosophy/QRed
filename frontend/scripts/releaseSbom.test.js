import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { resources } from "../src/restricted/assets.js";
import { summarizeBundleInputs } from "./bundleEvidence.mjs";
import { npmInventory, releaseSbom } from "./releaseSbom.mjs";
import copied from "./reviewedComponentNotices.json" with { type: "json" };

const frontend = resolve(import.meta.dirname, "..");
const sha256 = value => createHash("sha256").update(value).digest("hex");
const commit = "a".repeat(40), archiveSha256 = sha256("fictional release");
const lock = readFileSync(resolve(frontend, "package-lock.json"), "utf8");
const { packages } = JSON.parse(lock);
let inventory;
beforeAll(() => { inventory = npmInventory(); });

function fixture() {
  function report(kind, ...modules) {
    const inputs = ["src/app.js", ...modules.map(name => "node_modules/" + name + "/index.js")];
    return { ...summarizeBundleInputs(inputs, frontend, packages), kind, schema: 2, revision: commit, lockSha256: sha256(lock) };
  }
  return {
    commit, archiveSha256, npm: structuredClone(inventory),
    files: [
      ...copied.packages.flatMap(pkg => pkg.files.map(([, path, sha256]) => ({ path, sha256 }))),
      ...[...resources(false), ...resources(true)].map(({ path, sha256 }) => ({ path: path.slice(1), sha256 })),
    ],
    reports: {
      browser: report("browser", "react", "react-dom", "scheduler", "jsqr", "@noble/hashes"),
      "photo-scan-worker": report("photo-scan-worker", "jsqr", "qrcode", "qrcode/node_modules/pngjs"),
      "ink-discovery-worker": report("ink-discovery-worker"),
      "pages-worker": report("pages-worker", "jose"),
    },
  };
}

it("links the archive to the observed browser, workers, copied assets, patches and Go files", async () => {
  const input = fixture();
  input.npm.components.find(c => c.name === "jsqr").externalReferences = [{ type: "other", url: "file:///private/canary" }];
  const json = await releaseSbom(input);
  expect(json).not.toMatch(/private\/canary|node_modules|\.patch"|\.map"/);
  const bom = JSON.parse(json);
  expect(bom.bomFormat).toBe("CycloneDX");
  expect(bom.metadata.component).toMatchObject({
    type: "application", version: commit, hashes: [{ alg: "SHA-256", content: archiveSha256 }],
    properties: [{ name: "qred:frontend-lock-sha256", value: sha256(lock) }],
  });
  const components = new Map(bom.components.map(c => [c["bom-ref"], c]));
  expect(components.size).toBe(bom.components.length);
  const deps = new Map(bom.dependencies.map(d => [d.ref, d.dependsOn]));
  const root = deps.get(bom.metadata.component["bom-ref"]);
  // npm --omit=dev can drop React through a test peer. Select by actual bundle input instead.
  expect(root).toEqual(expect.arrayContaining(["react@18.3.1", "react-dom@18.3.1", "@tesseract.js-data/eng@1.0.0"]));
  expect(deps.get("react-dom@18.3.1")).toContain("scheduler@0.23.2");
  expect(deps.get("qrcode@1.5.4")).toContain("pngjs@5.0.0");
  expect(components.get("@noble/hashes@2.5.0").purl).toBe("pkg:npm/%40noble/hashes@2.5.0");
  expect(components.get("jsqr@1.4.0").properties).toEqual(expect.arrayContaining([
    { name: "qred:patch-sha256", value: sha256(readFileSync(resolve(frontend, "patches/jsqr+1.4.0.patch"))) },
    { name: "qred:source", value: "browser" }, { name: "qred:source", value: "photo-scan-worker" },
  ]));
  // The copied worker embeds a different version from the frontend installation.
  expect(deps.get("tesseract.js@6.0.1")).toEqual(expect.arrayContaining(["idb-keyval@6.2.1", "tesseract.js-core@6.1.2"]));
  expect(components.get("idb-keyval@6.2.1").hashes).toBeUndefined();
  for (const name of ["eslint", "vitest", "jose", "@napi-rs/canvas"]) {
    expect(bom.components.some(c => c.name === name)).toBe(false);
  }
  for (const ref of ["pngjs@7.0.0", "idb-keyval@6.2.5"]) expect(components.has(ref)).toBe(false);
  for (const resource of [...resources(false), ...resources(true)]) {
    expect(components.get(resource.path.slice(1)).hashes).toEqual([{ alg: "SHA-256", content: resource.sha256 }]);
  }
});

it.each([
  ["stale checkout", input => { input.reports.browser.revision = "b".repeat(40); }, /metadata/],
  ["stale lock", input => { input.reports.browser.lockSha256 = "0".repeat(64); }, /metadata/],
  ["missing worker", input => { delete input.reports["photo-scan-worker"]; }, /metadata/],
  ["unreported npm package", input => { input.npm.components = input.npm.components.filter(c => c.name !== "react"); }, /Missing npm/],
  ["changed integrity", input => { input.npm.components.find(c => c.name === "react").hashes[0].content = "ab".repeat(64); }, /integrity mismatch/],
  ["missing OCR model", input => { input.files = input.files.filter(f => !f.path.endsWith("eng.traineddata.gz")); }, /Missing or changed/],
  ["changed Go binary", input => { input.files.find(f => f.path.endsWith(".wasm")).sha256 = "0".repeat(64); }, /Missing or changed/],
  ["disconnected graph", input => { input.npm.dependencies.find(d => d.ref.startsWith("qrcode@")).dependsOn = []; }, /Disconnected/],
  ["invalid schema", input => { input.npm.serialNumber = "invalid"; }, /Invalid CycloneDX/],
])("rejects %s", async (_, change, error) => {
  const input = fixture();
  change(input);
  await expect(releaseSbom(input)).rejects.toThrow(error);
});

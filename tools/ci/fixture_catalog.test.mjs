import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixturePath, readFixture, readFixtureJson, paddedDemoKeys, unpaddedDemoKeys } from "../../frontend/src/testSupport/fixtureFiles.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const catalog = readFixtureJson("catalog.json");

function checkoutFiles() {
  return [...new Set(execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean))].filter(path => {
    try { return statSync(join(root, path)).isFile(); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  });
}
function validateCatalog(data, paths) {
  assert.equal(data.schema, 1);
  const known = new Set(paths);
  const dirs = [...new Set(paths.filter(path => path.startsWith("tests/fixtures/") && path.split("/").length > 3)
    .map(path => path.split("/").slice(0, 3).join("/")))].sort();
  const rootFiles = paths.filter(path => path.startsWith("tests/fixtures/") && path.split("/").length === 3).sort();
  assert.deepEqual(data.families.map(f => f.directory).sort(), dirs, "Fixture family inventory drift");
  assert.deepEqual(data.rootFiles.map(f => f.path).sort(), rootFiles, "Root fixture inventory drift");
  for (const f of data.families) {
    assert.match(f.id, /^[a-z0-9-]+$/);
    assert.equal(f.directory, "tests/fixtures/" + f.id);
    assert.match(f.purpose, /\S/);
    assert.match(f.provenance, /\S/);
    assert.ok(Array.isArray(f.generators));
    for (const p of [f.documentation, ...f.generators]) assert.ok(known.has(p), "Missing fixture reference: " + p);
  }
  for (const f of data.rootFiles) assert.match(f.purpose, /\S/);
  assert.deepEqual(data.legacyRootImages.slice().sort(), paths.filter(p => /^tests\/[^/]+\.(?:png|jpe?g)$/i.test(p)).sort(), "Uncataloged historical root image");
}

test("fixture families and generator documentation cover the checkout", () => validateCatalog(catalog, checkoutFiles()));
test("rejects missing family, stale generator or unregistered fixture inputs", () => {
  const paths = checkoutFiles();
  const missing = structuredClone(catalog); missing.families.pop();
  assert.throws(() => validateCatalog(missing, paths), /Fixture family inventory drift/);
  const stale = structuredClone(catalog); stale.families[0].generators.push("tests/fixtures/missing-generator.py");
  assert.throws(() => validateCatalog(stale, paths), /Missing fixture reference/);
  assert.throws(() => validateCatalog(catalog, [...paths, "tests/fixtures/new.pdf"]), /Root fixture inventory drift/);
});

test("fixture paths do not depend on working directory and cannot traverse outside the fixture root", () => {
  assert.equal(fixturePath("compact-qr", "invoice-footer-300dpi.png"), join(root, "tests/fixtures/compact-qr/invoice-footer-300dpi.png"));
  assert.equal(readFixture("compact-qr", "invoice-footer-300dpi.png").subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.throws(() => fixturePath("..", "inventory.json"), /inside tests\/fixtures/);
  assert.throws(() => fixturePath(root), /inside tests\/fixtures/);
});

test("shared demonstration identity retains the padded and unpadded forms", () => {
  for (const name of ["privateKey", "publicKey"]) {
    assert.equal(Buffer.from(paddedDemoKeys[name], "base64url").length, 32);
    assert.deepEqual(Buffer.from(paddedDemoKeys[name], "base64url"), Buffer.from(unpaddedDemoKeys[name], "base64url"));
    assert.equal(paddedDemoKeys[name], unpaddedDemoKeys[name] + "=");
  }
  assert.ok(Object.isFrozen(paddedDemoKeys));
  assert.ok(Object.isFrozen(unpaddedDemoKeys));
});

test("browser tests import support modules rather than other test modules", () => {
  for (const path of checkoutFiles().filter(path => /^tests\/.*\.py$/.test(path))) {
    const source = readFileSync(join(root, path), "utf8");
    assert.doesNotMatch(source, /^\s*(?:from\s+test_[\w.]+\s+import|import\s+test_[\w.]+)/m, "Cross-test import in " + path);
  }
});

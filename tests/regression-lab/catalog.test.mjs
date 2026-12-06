import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const data = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8"));
const inventory = JSON.parse(readFileSync(resolve(root, "tests/inventory.json"), "utf8"));
const fixtures = JSON.parse(readFileSync(resolve(root, "tests/fixtures/catalog.json"), "utf8"));

test("regression catalog only runs maintained, fictional and known existing tests", () => {
  assert.equal(data.schema, 1);
  assert.ok(Array.isArray(data.cases) && data.cases.length >= 5);
  const names = new Set();
  for (const entry of data.cases) {
    assert.match(entry.id, /^[a-z0-9-]+$/);
    assert.ok(!names.has(entry.id), "duplicate case name");
    names.add(entry.id);
    assert.ok(["unit", "browser"].includes(entry.kind));
    assert.ok(Array.isArray(entry.args) && entry.args.length);
    assert.match(entry.expected, /\S/);
    assert.match(entry.provenance, /fictional/);
    assert.match(entry.fixture, /^tests\/fixtures\/[A-Za-z0-9/_-]+$/);
    assert.ok(statSync(resolve(root, entry.fixture)).isDirectory());
    assert.ok(fixtures.families.some(family => family.directory === entry.fixture), "Uncataloged regression fixture: " + entry.fixture);
    const testPath = entry.args[0];
    assert.match(testPath, entry.kind === "unit" ? /^src\/[A-Za-z0-9/_.-]+\.test\.js$/ : /^tests\/test_[A-Za-z0-9_]+\.py$/);
    const target = entry.kind === "unit" ? resolve(root, "frontend", testPath) : resolve(root, testPath);
    assert.ok(statSync(target).isFile(), "missing maintained test: " + target);
    assert.ok(entry.kind === "unit" ? inventory.suites.vitest.includes("frontend/" + testPath) : inventory.suites.pytest.includes(testPath), "Regression target must be an inventoried automated suite: " + testPath);
    for (const arg of entry.args.slice(1)) assert.match(arg, /^--(?:minWorkers|maxWorkers)=1$/);
  }
});


test("regression runner refuses unknown and unsafe names without touching fixtures", () => {
  for (const caseName of ["..", "../private", "unknown_case"]) {
    const result = spawnSync(process.execPath, ["tools/regression-lab.mjs", caseName],
      { cwd: root, encoding: "utf8", timeout: 15000 });
    assert.equal(result.status, 2, "unsafe case should be rejected: " + caseName);
    assert.match(result.stderr, /Use: make reproduce CASE=/);
  }
});

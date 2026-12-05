import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Track test files, not test outcomes or the current CI shard layout.
// Include nonignored untracked files so a contributor can check new tests
// before staging them. Removed files must not survive as inventory entries.
const root = fileURLToPath(new URL("../../", import.meta.url));
function checkoutFiles() {
  const tracked = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  return [...new Set(tracked.split("\0").filter(Boolean))].filter(path => {
    try { return statSync(join(root, path)).isFile(); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  });
}

function runnerFor(path) {
  const basename = path.split("/").at(-1);
  if (/^test_.*\.py$/.test(basename)) return path.startsWith("tests/") ? "pytest" : "python-unittest";
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(basename)) return path.startsWith("frontend/") ? "vitest" : "node-test";
  if (/^test[-_].*\.[cm]?js$/.test(basename)) return "node-test";
  return null;
}

function validateInventory(inventory, paths) {
  const fail = message => { throw new Error(message); };
  const runners = ["vitest", "pytest", "node-test", "python-unittest"];
  const known = new Set(paths);
  const registered = new Set();
  const covered = new Set();
  if (inventory.schema !== 1 || !inventory.suites ||
      Object.keys(inventory.suites).sort().join(",") !== [...runners].sort().join(",") ||
      !Array.isArray(inventory.nonSuites) || !Array.isArray(inventory.standaloneChecks)) {
    fail("Unrecognized test inventory schema or runner groups");
  }
  function register(path) {
    if (typeof path !== "string" || !path || path.includes("\\") ||
        path.split("/").some(part => !part || part === "." || part === "..")) fail("Invalid repository-relative path: " + path);
    if (registered.has(path)) fail("Duplicate inventory path: " + path);
    if (!known.has(path)) fail("Missing inventory path: " + path);
    registered.add(path);
  }
  for (const runner of runners) {
    const entries = inventory.suites[runner];
    if (!Array.isArray(entries)) fail("Expected array for " + runner);
    for (const path of entries) {
      register(path);
      if (runnerFor(path) !== runner) fail("Incorrect runner for " + path + ": " + runner);
      covered.add(path);
    }
    if (entries.join("\n") !== [...entries].sort().join("\n")) fail("Unsorted inventory group: " + runner);
  }
  for (const entry of inventory.nonSuites) {
    register(entry.path);
    if (!runnerFor(entry.path) || typeof entry.reason !== "string" || !entry.reason.trim()) fail("Invalid non-suite exemption: " + entry.path);
    covered.add(entry.path);
  }
  for (const entry of inventory.standaloneChecks) {
    register(entry.path);
    if (runnerFor(entry.path) ||
        !["ci", "manual", "scheduled", "physical"].includes(entry.mode) ||
        typeof entry.purpose !== "string" || !entry.purpose.trim()) fail("Invalid standalone check: " + entry.path);
  }
  const missing = [...known].filter(path => runnerFor(path) && !covered.has(path)).sort();
  if (missing.length) fail("Unlisted test files:\n" + missing.join("\n"));
  return Object.fromEntries(runners.map(runner => [runner, inventory.suites[runner].length]));
}

const inventory = JSON.parse(readFileSync(join(root, "tests/inventory.json"), "utf8"));

test("test inventory covers every conventionally named suite in the checkout", t => {
  const counts = validateInventory(inventory, checkoutFiles());
  t.diagnostic(JSON.stringify(counts));
});

function example() {
  return {
    schema: 1,
    suites: {
      vitest: ["frontend/src/example.test.js"],
      pytest: ["tests/test_example.py"],
      "node-test": ["tools/example.test.mjs"],
      "python-unittest": ["tools/ci/test_example.py"],
    },
    nonSuites: [{ path: "tests/test_template.mjs", reason: "Substitution template" }],
    standaloneChecks: [{ path: "tools/replay.py", mode: "manual", purpose: "Local replay" }],
  };
}
const examplePaths = Object.values(example().suites).flat().concat("tests/test_template.mjs", "tools/replay.py");

test("accepts a complete, correctly classified inventory", () => {
  assert.deepEqual(validateInventory(example(), examplePaths), {
    vitest: 1, pytest: 1, "node-test": 1, "python-unittest": 1,
  });
});

test("fails when new tests are not listed, including specs and nested browser tests", () => {
  assert.throws(() => validateInventory(example(), [...examplePaths, "frontend/src/new.spec.ts", "tests/nested/test_new.py"]), /Unlisted test files:[\s\S]*new\.spec\.ts[\s\S]*test_new\.py/);
});

test("fails for stale, duplicate, misclassified and unexplained exemption entries", () => {
  assert.throws(() => validateInventory(example(), examplePaths.filter(path => path !== "frontend/src/example.test.js")), /Missing inventory path/);
  const duplicate = example();
  duplicate.suites.vitest.push("frontend/src/example.test.js");
  assert.throws(() => validateInventory(duplicate, examplePaths), /Duplicate inventory path/);
  const crossGroup = example();
  crossGroup.suites.pytest.push("frontend/src/example.test.js");
  assert.throws(() => validateInventory(crossGroup, examplePaths), /Duplicate inventory path/);
  const wrongRunner = example();
  wrongRunner.suites.vitest = [];
  wrongRunner.suites["node-test"].push("frontend/src/example.test.js");
  assert.throws(() => validateInventory(wrongRunner, examplePaths), /Incorrect runner/);
  const unexplained = example();
  unexplained.nonSuites[0].reason = "";
  assert.throws(() => validateInventory(unexplained, examplePaths), /Invalid non-suite exemption/);
  const unlisted = example();
  unlisted.nonSuites = [];
  assert.throws(() => validateInventory(unlisted, examplePaths), /Unlisted test files/);
});

test("requires existing, separate standalone checks and rejects invalid schema", () => {
  assert.throws(() => validateInventory(example(), examplePaths.filter(path => path !== "tools/replay.py")), /Missing inventory path/);
  const invalid = example();
  invalid.standaloneChecks[0].mode = "unknown";
  assert.throws(() => validateInventory(invalid, examplePaths), /Invalid standalone check/);
  assert.throws(() => validateInventory({ ...example(), schema: 2 }, examplePaths), /Unrecognized test inventory/);
});

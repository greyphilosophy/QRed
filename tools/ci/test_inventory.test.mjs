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
  if (inventory.schema !== 2 || !inventory.suites ||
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
  validateClassifications(inventory);
  return Object.fromEntries(runners.map(runner => [runner, inventory.suites[runner].length]));
}


// File-level annotations are independent of CI's fast/heavy selections.
// A suite can cover several features or levels; known extra resources are
// additive to runner prerequisites, not a complete dependency lockfile.
function validateClassifications(inventory) {
  const dimensions = ["features", "levels", "resources"];
  const taxonomy = inventory.taxonomy;
  const entries = inventory.classifications;
  assert.ok(taxonomy && entries && typeof entries === "object" && !Array.isArray(entries),
    "Missing test classification catalog");
  assert.deepEqual(Object.keys(taxonomy).sort(), dimensions);
  for (const dimension of dimensions) {
    const tags = taxonomy[dimension];
    assert.ok(Array.isArray(tags) && tags.length > 0 &&
      tags.every(tag => typeof tag === "string" && /^[a-z][a-z0-9-]*$/.test(tag)),
    "Invalid taxonomy for " + dimension);
    assert.deepEqual(tags, [...new Set(tags)].sort(), "Duplicate or unsorted taxonomy: " + dimension);
  }
  const required = Object.values(inventory.suites).flat().concat(inventory.standaloneChecks.map(entry => entry.path)).sort();
  assert.deepEqual(Object.keys(entries).sort(), required, "Missing or stale test classifications");
  for (const path of required) {
    const classification = entries[path];
    assert.ok(classification && typeof classification === "object" && !Array.isArray(classification),
      "Invalid classification: " + path);
    assert.deepEqual(Object.keys(classification).sort(), dimensions, "Unexpected dimensions: " + path);
    for (const dimension of dimensions) {
      const tags = classification[dimension];
      assert.ok(Array.isArray(tags) && tags.length > 0, "Missing " + dimension + ": " + path);
      assert.ok(tags.every(tag => taxonomy[dimension].includes(tag)), "Unknown " + dimension + " tag: " + path);
      assert.deepEqual(tags, [...new Set(tags)].sort(), "Duplicate or unsorted " + dimension + ": " + path);
    }
    const { resources, levels, features } = classification;
    if (levels.includes("performance")) assert.ok(features.includes("performance"), "Missing performance feature: " + path);
    if (/\.acceptance\.test\./.test(path)) assert.ok(levels.includes("acceptance"), "Missing acceptance level: " + path);
    if (/\.(?:integration|regression)\.test\./.test(path)) assert.ok(levels.includes("integration"), "Missing integration level: " + path);
    const runner = runnerFor(path);
    if (runner === "vitest" || runner === "node-test") assert.ok(resources.includes("node"), "Missing Node resource: " + path);
    if (runner === "pytest" || runner === "python-unittest") assert.ok(resources.includes("python"), "Missing Python resource: " + path);
    if (runner) {
      for (const resource of ["external-corpus", "local-photos", "physical-equipment", "public-network"]) {
        assert.ok(!resources.includes(resource), "Automated suite requires standalone-only resource " + resource + ": " + path);
      }
    }
    if (runner === "pytest") {
      assert.ok(levels.includes("e2e") && resources.includes("chromium") && resources.includes("built-app"), "Missing browser prerequisites: " + path);
    }
    const standalone = inventory.standaloneChecks.find(entry => entry.path === path);
    if (standalone?.mode === "physical") assert.ok(levels.includes("physical") && resources.includes("physical-equipment"), "Missing physical prerequisites: " + path);
    if (levels.includes("physical")) assert.equal(standalone?.mode, "physical", "Physical acceptance must be a separately listed manual protocol: " + path);
  }
}

// Positive, direct source evidence only; not a transitive dependency analyzer.
// Deliberately do not infer real recognition from a feature name or mocked worker.
function sourceResourceHints(source) {
  const hints = [];
  if (/@vitest-environment\s+(?:jsdom|happy-dom)\b/.test(source)) hints.push("dom-emulation");
  if (/(?:from\s+|require\(\s*|import\s*\(\s*)["']@napi-rs\/canvas["']/.test(source)) hints.push("native-canvas");
  if (/(?:execFileSync|execFile|spawnSync|spawn)\(\s*["'](?:pdftoppm|pdftotext)["']|subprocess\.(?:run|check_output|Popen|check_call)\(\s*\[\s*["'](?:pdftoppm|pdftotext)["']/.test(source)) hints.push("poppler");
  if (/from\s+["']tesseract\.js["']/.test(source) && /\bawait\s+createWorker\(/.test(source)) hints.push("ocr-model");
  if (/\bawait\s+renderPdfPage\(|=>\s*renderPdfPage\(/.test(source)) hints.push("pdf-raster");
  return hints.sort();
}

function verifySourceResources(path, source, classification) {
  const missing = sourceResourceHints(source).filter(resource => !classification.resources.includes(resource));
  assert.deepEqual(missing, [], "Missing source-evidenced resources for " + path + ": " + missing.join(", "));
}

const inventory = JSON.parse(readFileSync(join(root, "tests/inventory.json"), "utf8"));

test("test inventory covers every conventionally named suite in the checkout", t => {
  const counts = validateInventory(inventory, checkoutFiles());
  t.diagnostic(JSON.stringify(counts));
});

function example() {
  return {
    schema: 2,
    suites: {
      vitest: ["frontend/src/example.test.js"],
      pytest: ["tests/test_example.py"],
      "node-test": ["tools/example.test.mjs"],
      "python-unittest": ["tools/ci/test_example.py"],
    },
    nonSuites: [{ path: "tests/test_template.mjs", reason: "Substitution template" }],
    standaloneChecks: [{ path: "tools/replay.py", mode: "manual", purpose: "Local replay" }],
    taxonomy: {
      features: ["tooling"],
      levels: ["e2e", "integration", "unit"],
      resources: ["built-app", "chromium", "node", "python"],
    },
    classifications: {
      "frontend/src/example.test.js": { features: ["tooling"], levels: ["unit"], resources: ["node"] },
      "tests/test_example.py": { features: ["tooling"], levels: ["e2e"], resources: ["built-app", "chromium", "python"] },
      "tools/example.test.mjs": { features: ["tooling"], levels: ["unit"], resources: ["node"] },
      "tools/ci/test_example.py": { features: ["tooling"], levels: ["unit"], resources: ["python"] },
      "tools/replay.py": { features: ["tooling"], levels: ["integration"], resources: ["python"] },
    },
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
  assert.throws(() => validateInventory({ ...example(), schema: 3 }, examplePaths), /Unrecognized test inventory/);
});

test("classification guards reject missing, stale, unknown, duplicate and empty labels", () => {
  const path = "frontend/src/example.test.js";
  const missing = example(); delete missing.classifications[path];
  assert.throws(() => validateInventory(missing, examplePaths), /Missing or stale test classifications/);
  const stale = example(); stale.classifications["obsolete.test.js"] = stale.classifications[path];
  assert.throws(() => validateInventory(stale, examplePaths), /Missing or stale test classifications/);
  const unknown = example(); unknown.classifications[path].features = ["typo"];
  assert.throws(() => validateInventory(unknown, examplePaths), /Unknown features tag/);
  const duplicate = example(); duplicate.classifications[path].levels = ["unit", "unit"];
  assert.throws(() => validateInventory(duplicate, examplePaths), /Duplicate or unsorted levels/);
  const empty = example(); empty.classifications[path].resources = [];
  assert.throws(() => validateInventory(empty, examplePaths), /Missing resources/);
  const browser = example(); browser.classifications["tests/test_example.py"].resources = ["python"];
  assert.throws(() => validateInventory(browser, examplePaths), /Missing browser prerequisites/);
  const physical = example(); physical.standaloneChecks[0].mode = "physical";
  assert.throws(() => validateInventory(physical, examplePaths), /Missing physical prerequisites/);
});

test("directly evidenced frontend/browser resources are cataloged", t => {
  const files = [...inventory.suites.vitest, ...inventory.suites.pytest];
  for (const path of files) verifySourceResources(path, readFileSync(join(root, path), "utf8"), inventory.classifications[path]);
  t.diagnostic("Checked " + files.length + " frontend and browser suite sources");
});

test("detects explicit resource drift without guessing from feature names", () => {
  const source = [
    "/* @vitest-environment jsdom */",
    'import { createCanvas } from "@napi-rs/canvas";',
    'import { createWorker } from "tesseract.js";',
    'const worker = await createWorker("eng");',
    "const pixels = await renderPdfPage(page);",
    'execFileSync("pdftoppm", []);',
  ].join("\n");
  const hints = ["dom-emulation", "native-canvas", "ocr-model", "pdf-raster", "poppler"];
  assert.deepEqual(sourceResourceHints(source), hints);
  for (const resource of hints) {
    assert.throws(() => verifySourceResources("sample.test.js", source, {
      resources: hints.filter(tag => tag !== resource),
    }), /Missing source-evidenced resources/);
  }
  assert.deepEqual(sourceResourceHints("const mockOcr = vi.fn();"), []);
  assert.deepEqual(sourceResourceHints('subprocess.run(["pdftotext", "sample.pdf"])'), ["poppler"]);
});

test("rejects test-level and standalone-resource misclassification", () => {
  const path = "frontend/src/example.test.js";
  const performance = example();
  performance.taxonomy.levels.push("performance"); performance.taxonomy.levels.sort();
  performance.classifications[path].levels = ["performance"];
  assert.throws(() => validateInventory(performance, examplePaths), /Missing performance feature/);
  const physical = example();
  physical.taxonomy.resources.push("physical-equipment"); physical.taxonomy.resources.sort();
  physical.classifications[path].resources = ["node", "physical-equipment"];
  assert.throws(() => validateInventory(physical, examplePaths), /standalone-only resource/);
  const acceptance = example();
  const renamed = "frontend/src/example.acceptance.test.js";
  acceptance.suites.vitest = [renamed];
  acceptance.classifications[renamed] = acceptance.classifications[path];
  delete acceptance.classifications[path];
  assert.throws(() => validateInventory(acceptance, examplePaths.map(p => p === path ? renamed : p)), /Missing acceptance level/);
});

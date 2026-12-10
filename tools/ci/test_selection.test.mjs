import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root, inventory, plan, selectSuites, parseFilters, fastFiles, vitestBatches, ciArgs, heavyFiles, repositoryNodeArgs, validateExecutionPlan } from "../selection.mjs";
const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");

test("every inventory suite can be selected and filters combine with AND", () => {
  assert.deepEqual(selectSuites(), inventory.suites);
  const selected = selectSuites({ feature: "ocr", level: "acceptance" });
  assert.ok(selected.vitest.includes("frontend/src/verifier/sealingOcr.acceptance.test.js"));
  assert.ok(selected.pytest.includes("tests/test_sealing_ocr_acceptance.py"));
  for (const path of Object.values(selected).flat()) {
    assert.ok(inventory.classifications[path].features.includes("ocr"));
    assert.ok(inventory.classifications[path].levels.includes("acceptance"));
  }
  assert.ok(!Object.values(selected).flat().includes("docs/PHYSICAL_PRINT_BENCHMARK.md"));
  assert.throws(() => selectSuites({ feature: "not-a-feature" }), /Unknown feature/);
  assert.throws(() => selectSuites({ typo: "ocr" }), /Unknown typo/);
  assert.throws(() => parseFilters(["--feature"]), /Invalid/);
  assert.throws(() => parseFilters(["--feature", "ocr", "--feature", "qr"]), /repeated/);
  assert.deepEqual(parseFilters(["--feature", "ocr", "--level", ""]), { feature: "ocr" });
});

test("fast and isolated suites cover every Vitest file and OCR stays single-worker", () => {
  const heavy = [...new Set(Object.values(plan.heavy).flatMap(heavyFiles))];
  const distinct = [...fastFiles(), ...heavy, ...plan.watermark, plan.ocr.file];
  assert.equal(new Set(distinct).size, distinct.length);
  assert.deepEqual(distinct.map(path => "frontend/" + path).sort(), [...inventory.suites.vitest].sort());
  assert.equal(ciArgs("fast", ["--shard=1/2"]).args.at(-1), "--shard=1/2");
  assert.throws(() => ciArgs("fast", ["--shard=3/2"]), /Unknown fast shard/);
  assert.throws(() => ciArgs("heavy", ["unknown"]), /Unknown test partition/);
  assert.throws(() => ciArgs("ocr", ["identifier", "--passWithNoTests"]), /Unexpected/);
  assert.deepEqual(vitestBatches(["frontend/" + plan.ocr.file]), [[plan.ocr.file, ...plan.ocr.workerArgs]]);
});

function matrixNames(job, key) {
  const part = workflow.split("  " + job + ":\n")[1]?.split("\n    steps:\n")[0];
  assert.ok(part, "Missing workflow job: " + job);
  const line = part.split("\n").find(line => line.startsWith("        " + key + ": ["));
  assert.ok(line?.endsWith("]"), "Missing name-only matrix: " + job);
  return line.slice(line.indexOf("[") + 1, -1).split(",").map(s => s.trim());
}

test("CI retains named partitions and invokes the shared selection plan", () => {
  assert.deepEqual(matrixNames("frontend-heavy-tests", "shard"), Object.keys(plan.heavy));
  assert.deepEqual(matrixNames("sealing-ocr-acceptance", "group"), Object.keys(plan.ocr.groups));
  assert.deepEqual(matrixNames("e2e-tests", "shard"), Object.keys(plan.e2e));
  for (const kind of ["heavy", "ocr", "watermark"]) assert.ok(workflow.includes("node ../tools/selection.mjs ci " + kind));
  assert.ok(workflow.includes("node tools/selection.mjs ci e2e"));
  assert.deepEqual(plan.fastShards, ["1/2", "2/2"]);
  assert.match(workflow, /npm run test:fast -- --shard=/);
  for (const name of Object.keys(plan.e2e)) assert.deepEqual(ciArgs("e2e", [name]).args, plan.e2e[name]);
});

test("frontend shards without Poppler setup have no Poppler suites", () => {
  const poppler = new Set(selectSuites({ resource: "poppler" }).vitest);
  const needsPoppler = file => poppler.has("frontend/" + file);
  const job = name => workflow.split("  " + name + ":\n")[1].split(/\n  [\w-]+:\n/)[0];
  assert.doesNotMatch(job("frontend-fast-tests"), /poppler-utils/);
  assert.deepEqual(fastFiles().filter(needsPoppler), []);
  const withoutPoppler = Object.entries(plan.heavy)
    .filter(([, args]) => !heavyFiles(args).some(needsPoppler))
    .map(([name]) => `matrix.shard != '${name}'`);
  const heavy = job("frontend-heavy-tests");
  assert.match(heavy, /apt-get install -y poppler-utils/);
  const condition = heavy.match(/Install PDF rasterizer for regression tests\n +if: (.+)/)?.[1];
  assert.equal(condition, withoutPoppler.join(" && "));
});

// Test paths must be complete inventoried paths, not arbitrary CLI fragments.
test("the plan references inventoried files and keeps filters fail-closed", () => {
  assert.equal(validateExecutionPlan(), true);
  let bad = structuredClone(plan);
  bad.heavy["pdf-and-scanning"].push("--passWithNoTests");
  assert.throws(() => validateExecutionPlan(inventory, bad), /Invalid heavy Vitest file selector/);
  bad = structuredClone(plan);
  bad.heavy["high-res-photo"].push("-t", "unrelated");
  assert.throws(() => validateExecutionPlan(inventory, bad), /Unexpected heavy test-name filter/);
  bad = structuredClone(plan);
  bad.profiles.ocr.vitest[0] = "src/verifier/missing.test.js";
  assert.throws(() => validateExecutionPlan(inventory, bad), /Unknown test file/);
  bad = structuredClone(plan);
  bad.profiles.ocr.vitest.pop();
  assert.throws(() => validateExecutionPlan(inventory, bad), /Invalid profile Vitest selectors/);
  bad = structuredClone(plan);
  bad.profiles.scanner.pytest.push("tests/test_missing.py");
  assert.throws(() => validateExecutionPlan(inventory, bad), /Unknown or duplicate browser profile file/);
  bad = structuredClone(plan);
  // The real pytest collection guard checks all node IDs and the inventory.
  // Also reject switches capable of weakening the configured partition runs.
  bad.e2e["pdf-home"].push("--collect-only");
  assert.throws(() => validateExecutionPlan(inventory, bad), /Unsupported browser partition argument/);
  // Vitest CLI filters are substring matches. Prevent two inventoried paths
  // from aliasing each other when selected by their full frontend-relative path.
  const aliased = structuredClone(inventory);
  aliased.suites.vitest.push("frontend/extra/" + aliased.suites.vitest[0].slice("frontend/".length));
  assert.throws(() => validateExecutionPlan(aliased, plan), /Ambiguous Vitest path filter/);
  assert.deepEqual(heavyFiles(["src/example.spec.ts", "src/example.test.jsx"]), ["src/example.spec.ts", "src/example.test.jsx"]);
});

test("CI and local repository Node guards use the inventory rather than a second file list", () => {
  assert.deepEqual(ciArgs("repository-node"), { runner: "node-test", args: ["--test", ...inventory.suites["node-test"]] });
  const extended = structuredClone(inventory);
  extended.suites["node-test"].push("tools/ci/new_guard.test.mjs");
  assert.equal(ciArgs("repository-node", [], extended).args.at(-1), "tools/ci/new_guard.test.mjs");
  assert.throws(() => repositoryNodeArgs([]), /Invalid repository Node test selection/);
  assert.throws(() => repositoryNodeArgs(["tools/missing.test.mjs"]), /Invalid repository Node test selection/);
  assert.match(workflow, /run: node tools\/selection\.mjs ci repository-node/);
  assert.match(workflow, /python tools\/ci\/repository_checks\.py/);
});

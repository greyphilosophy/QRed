import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventory, plan, fastFiles } from "../selection.mjs";
import { validateProfiles, benchmarkReportComplete } from "../optical-benchmarks.mjs";
import { createBenchmarkOutput } from "../../frontend/src/qr/testSupport/opticalBenchmarkReport.js";

test("benchmark profiles reuse mandatory regression files in the fast CI suite", () => {
  assert.deepEqual(validateProfiles(), ["adaptive-dispatch", "black-bar-height", "stronger-watermark-ecc"]);
  assert.deepEqual(Object.values(plan.benchmarks).map(p => p.expectedRecords), [8, 6, 2]);
  for (const profile of Object.values(plan.benchmarks)) assert.ok(fastFiles().includes(profile.suite));
  const bad = structuredClone(plan.benchmarks);
  bad["adaptive-dispatch"].suite = "src/qr/missing.regression.test.js";
  assert.throws(() => validateProfiles(bad, inventory), /Invalid benchmark profile/);
  bad["adaptive-dispatch"].suite = bad["black-bar-height"].suite;
  assert.throws(() => validateProfiles(bad, inventory), /Invalid benchmark profile/);
});

test("ordinary regression execution does not record times or emit artifacts", () => {
  const output = createBenchmarkOutput();
  assert.equal(output.enabled, false);
  assert.equal(output.start(), null);
  assert.equal(output.elapsed(null), null);
  assert.deepEqual(output.revision({ trackChanges: true }), {});
  output.write({ cases: [] });
  output.exportPdf("ignored.pdf", new Uint8Array([1]));
});

test("opt-in output writes measured JSON and optional PDFs only to its chosen destination", () => {
  const directory = mkdtempSync(join(tmpdir(), "qred-optical-report-"));
  try {
    const output = createBenchmarkOutput({ directory });
    assert.ok(output.enabled);
    assert.ok(Number.isFinite(output.elapsed(output.start())));
    assert.match(output.revision().revision, /^[0-9a-f]{40}$/);
    output.write({ completed: true, photoResults: [{ elapsedMs: 0 }] });
    output.exportPdf("sample.pdf", new Uint8Array([1, 2, 3]));
    assert.equal(JSON.parse(readFileSync(join(directory, "results.json"), "utf8")).completed, true);
    assert.ok(existsSync(join(directory, "sample.pdf")));
    assert.throws(() => output.exportPdf("../outside.pdf", new Uint8Array()), /Invalid benchmark PDF filename/);
    const file = join(directory, "other.json");
    createBenchmarkOutput({ file }).write({ cases: [{ elapsedMs: 1 }] });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).cases.length, 1);
    assert.throws(() => createBenchmarkOutput({ file, directory }), /Choose a benchmark file or directory/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("incomplete or unmeasured reports cannot be treated as benchmark success", () => {
  const profile = plan.benchmarks["adaptive-dispatch"];
  const report = { cases: Array.from({ length: 8 }, () => ({ elapsedMs: 1 })) };
  assert.equal(benchmarkReportComplete(profile, report), true);
  assert.equal(benchmarkReportComplete(profile, { cases: report.cases.slice(1) }), false);
  assert.equal(benchmarkReportComplete(profile, { cases: report.cases.map(() => ({ elapsedMs: null })) }), false);
  const ecc = plan.benchmarks["stronger-watermark-ecc"];
  assert.equal(benchmarkReportComplete(ecc, { photoResults: [{ elapsedMs: 1 }, { elapsedMs: 1 }] }), false);
  assert.equal(benchmarkReportComplete(ecc, { completed: true, photoResults: [{ elapsedMs: 1 }, { elapsedMs: 1 }] }), true);
});

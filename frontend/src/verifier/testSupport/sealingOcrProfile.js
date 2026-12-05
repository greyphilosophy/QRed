import { performance } from "node:perf_hooks";
import process from "node:process";
import { writeJson } from "./sealingOcrTrace.js";

// The synthetic test harness must never log OCR transcript or document data.
const STAGES = new Set(["seal-and-source-ocr", "authenticate-seal", "optical-pdf-scan",
  "authenticate-scanned", "independent-page-ocr", "compare-signed-evidence", "create-review-items",
  "pdf-page-render", "pdf-original-raster-cache-hit", "pdf-optical-page-scan",
  "pdf-footer-region-detection", "pdf-footer-symbol-decoding",
  "pdf-page-aligned-recovery", "pdf-legacy-qr-recovery",
  "pdf-test-only-legacy-qr-skipped"]);
export function createSealingOcrProfiler(directory, mode) {
  if (!["sealing", "verification"].includes(mode)) throw new Error("Unknown OCR profiling mode");
  const phases = [];
  const check = stage => { if (!STAGES.has(stage)) throw new Error("Unknown OCR profile stage"); };
  const record = (stage, start) => phases.push({ stage, milliseconds: Math.round(performance.now() - start) });
  return {
    recordStage(stage, milliseconds) {
      check(stage);
      if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new Error("Invalid optical scan timing");
      phases.push({ stage, milliseconds: Math.round(milliseconds) });
    },
    async time(stage, work) {
      check(stage);
      const started = performance.now();
      try { return await work(); }
      finally { record(stage, started); }
    },
    timeSync(stage, work) {
      check(stage);
      const started = performance.now();
      try { return work(); }
      finally { record(stage, started); }
    },
    snapshot(trace) {
      const workers = Array.isArray(trace?.workers) ? trace.workers : [];
      const passes = workers.flatMap(worker => worker.passes || []);
      return {
        schema: "qred-fictional-ocr-timings-v1", mode,
        phases: phases.map(phase => ({ ...phase })),
        workerCount: workers.length,
        recognitionPasses: passes.length,
        workerStartupMs: Math.round(workers.reduce((sum, worker) =>
          sum + (Number.isFinite(worker.startupMs) ? worker.startupMs : 0), 0)),
        recognitionMs: Math.round(passes.reduce((sum, pass) =>
          sum + (Number.isFinite(pass.elapsedMs) ? pass.elapsedMs : 0), 0)),
      };
    },
    finish(trace) {
      const report = this.snapshot(trace);
      // Only committed, fictional documents are processed by this test harness.
      if (process.env.QRED_TEST_ARTIFACT_DIR || process.env.QRED_PROFILE_OCR === "1") {
        writeJson(directory, "performance.json", report);
        if (process.env.QRED_TEST_ARTIFACT_DIR) {
          console.log("[QRed synthetic OCR timing] " + JSON.stringify(report));
        }
      }
      return report;
    },
  };
}

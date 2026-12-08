import { expect, it } from "vitest";
import { scanDecisionDiagnostic, scanStageDiagnostic, scanStageFeedback } from "./photoScanDiagnostics.js";
import { photoScanTimeoutAction } from "./photoScanBudget.js";

// Timing checkpoints must never include pixels, payloads, exception text,
// camera identifiers or arbitrary decoder strings.
it("keeps only an allowlisted stage and finite rounded duration", () => {
  const raw = { stage: "ordinary-qr", elapsedMs: 4123.6, text: "private text", pixels: [1, 2], deviceId: "private camera",
    payload: "private payload", error: new Error("private error"), decoderMessage: "private decoder string" };
  expect(scanStageDiagnostic(raw)).toEqual({ stage: "ordinary-qr", elapsedMs: 4124 });
  expect(scanStageFeedback(raw)).toBe(" Last reported step: reading conventional QR codes (4.1 s into decoding).");
});

// Optional developer diagnostics remain separate from worker/UI progress.
// Never forward preparation objects, image coordinates, pixels or payloads.
it("keeps routing decisions separate from progress and strips all document evidence", () => {
  const raw = { stage: "page-aligned-preview", elapsedMs: 14.6, decision: "promising", reason: "page-patterns",
    text: "private seal", pixels: [1, 2, 3], mapping: { x: 12, y: 34 }, preparation: { source: "private image" } };
  expect(scanDecisionDiagnostic(raw)).toEqual({ stage: "page-aligned-preview", elapsedMs: 15,
    decision: "promising", reason: "page-patterns" });
  expect(scanStageDiagnostic(raw)).toEqual({ stage: "page-aligned-preview", elapsedMs: 15 });
  expect(scanStageFeedback(raw)).not.toContain("private");
});

it.each([
  { stage: "private stage" }, { decision: "private decision" }, { reason: "private reason" },
  { decision: "constructor" }, { reason: "constructor" }, { elapsedMs: NaN }, { elapsedMs: -1 },
])("rejects non-allowlisted routing diagnostics: %j", changed => {
  expect(scanDecisionDiagnostic({ stage: "watermark-regions", elapsedMs: 20,
    decision: "interrupted", reason: "deadline", ...changed })).toBeNull();
});

it.each([null, {}, { stage: "private text", elapsedMs: 1 }, { stage: "constructor", elapsedMs: 1 },
  { stage: "footer", elapsedMs: NaN }, { stage: "footer", elapsedMs: Infinity },
  { stage: "footer", elapsedMs: -1 }, { stage: "footer", elapsedMs: 600001 },
  { stage: "footer", elapsedMs: "private" }])("ignores malformed or non-allowlisted stage metadata: %j", value => {
  expect(scanStageDiagnostic(value)).toBeNull();
  expect(scanStageFeedback(value)).toBe("");
});

it("retains partial chunks without claiming the last stage explains a timeout", () => {
  const partial = { status: "found-multiple", texts: ["partial seal"] };
  const result = photoScanTimeoutAction(partial, { stage: "page-aligned", elapsedMs: 6200, private: "private" });
  expect(result).toMatchObject({ ...partial, timedOut: true,
    scanDiagnostic: { stage: "page-aligned", elapsedMs: 6200 } });
  expect(result.message).toContain("Last reported step: checking page layouts (6.2 s into decoding).");
  expect(result.message).not.toContain("partial seal");
  expect(result.message).not.toContain("private");
  expect(partial).toEqual({ status: "found-multiple", texts: ["partial seal"] });
});

it("identifies the loaded scanner from its public asset hash without logging URLs", () => {
  const path = "/assets/photoScan.worker-Ab_12-pr.js?private=sample";
  const action = photoScanTimeoutAction(null, null, path);
  expect(action.message).toContain("Scanner build Ab_12-pr.");
  expect(action.message).not.toContain("private");
  expect(photoScanTimeoutAction(null, null, "/src/photoScan.worker.js").message).not.toContain("Scanner build");
});

it.each(["scan-evidence", "page-aligned-preview", "curved-page", "watermark-regions", "qr-full-detail", "qr-rescaled", "qr-filtered", "qr-modules"])(
  "keeps the %s checkpoint for progress and timeout feedback", stage => {
    const input = { stage, elapsedMs: 1200 };
    expect(scanStageDiagnostic(input)).toEqual(input);
    expect(scanStageFeedback(input)).toContain("1.2 s");
  });

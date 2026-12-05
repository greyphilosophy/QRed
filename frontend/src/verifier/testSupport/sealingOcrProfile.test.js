import { expect, it, vi } from "vitest";
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adaptCanvasOcrWorker, finishOcrTrace, observeWorker, startOcrTrace } from "./sealingOcrTrace.js";
import { createSealingOcrProfiler } from "./sealingOcrProfile.js";

it("encodes a source canvas only once before actual independent recognition", async () => {
  const directory = mkdtempSync(join(tmpdir(), "qred-ocr-transport-"));
  try {
    const trace = startOcrTrace(directory, "verification");
    const recognize = vi.fn(async () => ({ data: { text: "Fictional text", confidence: 99, blocks: [] } }));
    const raw = {
      setParameters: vi.fn(async () => {}),
      recognize,
      terminate: vi.fn(async () => {}),
    };
    const bytes = Buffer.alloc(24); bytes.writeUInt32BE(120, 16); bytes.writeUInt32BE(60, 20);
    const input = { toBuffer: vi.fn(() => bytes) };
    const worker = adaptCanvasOcrWorker(observeWorker(raw, 4.7));
    await worker.recognize(input, {}, {});
    expect(input.toBuffer).toHaveBeenCalledOnce();
    // observeWorker wraps raw.recognize; assert against the original spy.
    expect(recognize).toHaveBeenCalledWith(bytes, {}, {});
    expect(trace.workers).toHaveLength(1);
    expect(trace.workers[0].startupMs).toBe(5);
    expect(trace.workers[0].passes[0]).toMatchObject({ width: 120, height: 60, text: "Fictional text" });
    await worker.terminate();
    await finishOcrTrace(trace);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("profiles only allowlisted phase timings without leaking OCR results", async () => {
  const directory = mkdtempSync(join(tmpdir(), "qred-ocr-profile-"));
  try {
    const profile = createSealingOcrProfiler(directory, "verification");
    const result = await profile.time("independent-page-ocr", async () => "PRIVATE OCR TEXT");
    expect(result).toBe("PRIVATE OCR TEXT");
    const value = profile.timeSync("compare-signed-evidence", () => 17);
    expect(value).toBe(17);
    const report = profile.snapshot({ workers: [{ startupMs: 7,
      passes: [{ elapsedMs: 12 }, { elapsedMs: 15 }] }] });
    expect(report).toMatchObject({ mode: "verification", recognitionPasses: 2, workerStartupMs: 7,
      recognitionMs: 27, phases: [
        { stage: "independent-page-ocr", milliseconds: expect.any(Number) },
        { stage: "compare-signed-evidence", milliseconds: expect.any(Number) },
      ] });
    expect(JSON.stringify(report)).not.toContain("PRIVATE OCR TEXT");
    expect(() => profile.timeSync("PRIVATE STAGE", () => 1)).toThrow("Unknown OCR profile stage");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("records only fixed optical scan stages without pixel or document metadata", () => {
  const profile = createSealingOcrProfiler("test-artifacts/fictional", "verification");
  profile.recordStage("pdf-page-render", 23.4);
  profile.recordStage("pdf-page-aligned-recovery", 12.6);
  profile.recordStage("pdf-original-raster-cache-hit", 0);
  const report = profile.snapshot({ workers: [] });
  expect(report.phases).toEqual([
    { stage: "pdf-page-render", milliseconds: 23 },
    { stage: "pdf-page-aligned-recovery", milliseconds: 13 },
    { stage: "pdf-original-raster-cache-hit", milliseconds: 0 },
  ]);
  expect(() => profile.recordStage("private-page-text", 1)).toThrow("Unknown OCR profile stage");
  expect(() => profile.recordStage("pdf-page-render", NaN)).toThrow("Invalid optical scan timing");
});

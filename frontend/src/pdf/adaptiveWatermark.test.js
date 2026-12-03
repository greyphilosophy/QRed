import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { repackPageSeals } from "../sealRepacking.js";
import { qrPayloadBytes } from "../sealFormat.js";
import { strongerWatermarkRepresentations, tryStrongerWatermark } from "./adaptiveWatermark.js";
import { planPdfWatermarks } from "./watermark.js";
import { MIN_WATERMARK_MODULE_SIZE } from "./watermarkPlacement.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const makeRecord = length => createQRedSeals({ ...keys, content: "a".repeat(length),
  timestamp: "2026-12-01T00:00:00Z", encodingStrategy: "plaintext",
  pageContext: { pageNumber: 1, pageCount: 1 } });
async function blankPage(size = [612, 792]) {
  const pdf = await PDFDocument.create(); pdf.addPage(size);
  return new Blob([await pdf.save()], { type: "application/pdf" });
}
async function representations(record) {
  const result = [];
  for await (const candidate of strongerWatermarkRepresentations(record)) result.push(candidate);
  return result;
}

describe("bounded stronger watermark representations", () => {
  it("offers four H pieces when a large one-QR record cannot fit a stronger single symbol", async () => {
    const record = await makeRecord(2547);
    expect(qrPayloadBytes(record.seals[0])).toHaveLength(2632);
    const candidates = await representations(record);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].errorCorrectionLevel).toBe("H");
    expect(candidates[0].record.seals).toHaveLength(4);
    expect(candidates[0].record.seals.map(seal => qrPayloadBytes(seal).length)).toEqual([698, 698, 698, 698]);
    expect(candidates[0].record.seals.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }).version))
      .toEqual([29, 29, 29, 29]);
  });

  it("chooses correction that fits physical module size before spending a decode attempt", async () => {
    const record = await makeRecord(1500), file = await blankPage([360, 540]);
    const requested = { omitEntry: true, pageAlignedOnly: true };
    expect((await planPdfWatermarks(file, [record], [0], { ...requested, errorCorrectionLevel: "Q" }))[0]).toBeNull();
    const [medium] = await planPdfWatermarks(file, [record], [0], { ...requested, errorCorrectionLevel: "M" });
    expect(medium?.pageAligned).toBe(true);
    const result = await tryStrongerWatermark(file, [record], 0);
    expect(result?.layout).toMatchObject({ pageAligned: true, errorCorrectionLevel: "M", gray: .90 });
    const size = createQRedQrSymbol(record.seals[0], { errorCorrectionLevel: "M" }).modules.size;
    expect(Math.min(result.layout.boxes[0].width, result.layout.boxes[0].height) / size)
      .toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
    expect(result.record).toBe(record);
  }, 30_000);

  it("does not manufacture a complete transport from one partial chunk", async () => {
    const record = await makeRecord(1800), parts = await repackPageSeals(record.seals);
    const partial = { seals: [parts[0]] };
    const candidates = await representations(partial);
    expect(candidates.every(candidate => candidate.record === partial && candidate.record.seals.length === 1)).toBe(true);
  });

  it("stops queued cancellation before placing or checking a candidate", async () => {
    const record = await makeRecord(2547), file = await blankPage(), controller = new AbortController(), events = [];
    await expect(tryStrongerWatermark(file, [record], 0, { signal: controller.signal,
      onProgress(event) { events.push(event); setTimeout(() => controller.abort(), 0); },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toEqual([{ stage: "placing", pageNumber: 1, pageCount: 1 }]);
    expect(record.seals).toHaveLength(1);
  });
});

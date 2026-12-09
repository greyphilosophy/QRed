import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { concatenate, decodeTransport, qrPayloadBytes } from "../sealFormat.js";
import { repackPageSeals, withPageSealTransport } from "../sealRepacking.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { tryStrongerWatermark } from "./adaptiveWatermark.js";
import { renderSealedPdf } from "./renderSealedPdf.js";
import { analyzePdfWatermarkPage, planPdfWatermarks, stampWatermarks } from "./watermark.js";
import { watermarkAllocationCandidates } from "./watermarkAllocation.js";
import { analyzeWatermarkPage } from "./watermarkPlacement.js";
import { summarizeWatermarkObstruction } from "./watermarkObstruction.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";

// Render, stamp, measure obstruction and allocate with real PDFs. Force preflight
// outcomes to exercise bounded failures, rollback and cancellation. Separate
// optical acceptance tests establish actual clean/photo readability.
const preflight = vi.hoisted(() => ({ checks: [], decide: null }));
vi.mock("./watermark.js", async importOriginal => {
  const real = await importOriginal();
  return { ...real, planPdfWatermarks: vi.fn(real.planPdfWatermarks),
    analyzePdfWatermarkPage: vi.fn(real.analyzePdfWatermarkPage),
    checkWatermarks: async (bytes, layouts, records, progress = {}) => {
      const failed = [];
      for (let index = 0; index < layouts.length; index++) {
        const layout = layouts[index];
        if (!layout) continue;
        const seals = [...records[index].seals];
        const lengths = seals.map(seal => decodeTransport(qrPayloadBytes(seal)).data.length);
        const highFour = layout.errorCorrectionLevel === "H" && seals.length === 4;
        const check = { bytes, index, seals, lengths, layout: structuredClone(layout),
          balanced: highFour && Math.max(...lengths) - Math.min(...lengths) <= 1,
          unequal: highFour && Math.max(...lengths) - Math.min(...lengths) > 1 };
        preflight.checks.push(check);
        const outcome = preflight.decide(check);
        if (outcome.accept) continue;
        failed.push(index);
        progress.onFailure?.(index, "Forced preflight failure for state-machine coverage.");
        if (outcome.survivingParts?.length) progress.onPartial?.(index, outcome.survivingParts, layout);
      }
      return failed;
    } };
});
vi.mock("./watermarkAllocation.js", async importOriginal => {
  const real = await importOriginal();
  return { ...real, watermarkAllocationCandidates: vi.fn(real.watermarkAllocationCandidates) };
});

const directory = "../tests/fixtures/adaptive-watermark/";
const reference = JSON.parse(readFileSync(`${directory}expected.json`, "utf8"));
const sourceBytes = readFileSync(directory + reference.source.file);
const fixture = () => ({
  file: new File([sourceBytes], reference.source.file, { type: "application/pdf" }),
  record: structuredClone(reference),
});
const raster = file => withPdfDocument(file, pdf => renderPdfPage(pdf, 1));
const envelopeOf = seals => {
  const chunks = seals.map(seal => decodeTransport(qrPayloadBytes(seal))).sort((a, b) => a.chunk_number - b.chunk_number);
  return chunks[0].multipart ? concatenate(chunks.map(chunk => chunk.data)) : chunks[0].bytes;
};
async function expectSameSignedRecord(seals) {
  expect(envelopeOf(seals)).toEqual(envelopeOf(reference.seals));
  const original = await verifyQRedSeals(reference.seals, reference.publicKey);
  const result = await verifyQRedSeals(seals.toReversed(), reference.publicKey);
  expect(result).toMatchObject({ status: "VALID", signature_valid: true, content: original.content,
    record_id: original.record_id, page_hash: original.page_hash, evidence: original.evidence });
  return original;
}

beforeEach(() => {
  preflight.checks = [];
  preflight.decide = () => ({ accept: false });
  vi.mocked(analyzePdfWatermarkPage).mockClear();
  vi.mocked(watermarkAllocationCandidates).mockClear();
});

describe("content-aware sealing state transitions", () => {
  it("uses actual partial indexes and original-page measurements for at most two unequal retries", async () => {
    const { file, record } = fixture(), before = structuredClone(record);
    preflight.decide = check => ({ accept: false,
      ...(check.balanced ? { survivingParts: [0, 1, 3] } : {}) });
    // A failed candidate must never replace the caller's live record or
    // publish a partial checkpoint that belongs only to this trial.
    const records = [record], onPartial = vi.fn();
    expect(await tryStrongerWatermark(file, records, 0, { onPartial })).toBeNull();
    expect(records[0]).toBe(record);
    expect(onPartial).not.toHaveBeenCalled();
    expect(preflight.checks.filter(check => check.balanced)).toHaveLength(1);
    const unequal = preflight.checks.filter(check => check.unequal);
    expect(unequal).toHaveLength(2);
    expect(unequal[0].seals).not.toEqual(unequal[1].seals);
    expect(analyzePdfWatermarkPage).toHaveBeenCalledTimes(1);
    expect(watermarkAllocationCandidates).toHaveBeenCalledTimes(1);
    const [seals, options] = vi.mocked(watermarkAllocationCandidates).mock.calls[0];
    expect(options).toMatchObject({ failedParts: [2], maxCandidates: 2 });
    expect(seals).toEqual(preflight.checks.find(check => check.balanced).seals);
    const original = await raster(file);
    const expected = summarizeWatermarkObstruction(analyzeWatermarkPage(original), options.boxes);
    expect(options.obstruction).toEqual(expected);
    expect(options.obstruction.some(item => item.inkCoverage > .05)).toBe(true);
    // A rejected stamp can contaminate the next render even when its
    // transport is correct. Compare each trial with a single independent
    // stamp on the original page, including the initial balanced attempt.
    expect(preflight.checks.map(check => check.balanced)).toEqual([true, false, false]);
    for (const { bytes, layout, seals } of preflight.checks) {
      const fresh = await PDFDocument.load(sourceBytes, { updateMetadata: false });
      await stampWatermarks(fresh, [layout], [{ seals }]);
      const expectedPage = await raster(new Blob([await fresh.save({ updateFieldAppearances: false })]));
      const actual = await raster(new Blob([bytes]));
      expect([actual.width, actual.height]).toEqual([original.width, original.height]);
      expect(actual.data.some((value, i) => value !== original.data[i])).toBe(true);
      expect(actual.data.length).toBe(expectedPage.data.length);
      expect(actual.data.every((value, i) => value === expectedPage.data[i])).toBe(true);
    }
    for (const check of unequal) await expectSameSignedRecord(check.seals);
    expect(record).toEqual(before);
  }, 30_000);

  it("leaves the caller's layout and failed parts intact after exhausting allocation retries", async () => {
    const { file, record } = fixture();
    const balanced = withPageSealTransport(record, await repackPageSeals(record.seals));
    const records = [balanced];
    const [layout] = await planPdfWatermarks(file, records, [0], { omitEntry: true, errorCorrectionLevel: "H" });
    const previous = { layout: { ...layout, gray: .87 }, failedParts: [2] };
    const before = structuredClone(previous);
    // A failed lighter trial must not overwrite the last known placement
    // or its recovery checkpoint when the caller falls back.
    // No new aligned layout fits, so only the prior four-H layout is available.
    await vi.mocked(planPdfWatermarks).withImplementation(async () => [null], async () => {
      expect(await tryStrongerWatermark(file, records, 0, {}, previous)).toBeNull();
    });
    expect(preflight.checks).toHaveLength(2);
    expect(preflight.checks.every(check => check.unequal && check.layout.gray === .90)).toBe(true);
    expect(previous).toEqual(before);
    expect(records[0]).toBe(balanced);
  }, 30_000);

  it.each(["success", "all-four-fail"])("does not analyze the source or allocate after balanced %s", async outcome => {
    const { file, record } = fixture();
    preflight.decide = check => ({ accept: check.balanced && outcome === "success" });
    const result = await tryStrongerWatermark(file, [record], 0);
    expect(preflight.checks).toHaveLength(1);
    expect(preflight.checks[0].balanced).toBe(true);
    if (outcome === "success") await expectSameSignedRecord(result.record.seals);
    else expect(result).toBeNull();
    // Only partial four-H recovery justifies source analysis and up to
    // two unequal retries. No surviving parts means no allocation signal.
    expect(analyzePdfWatermarkPage).not.toHaveBeenCalled();
    expect(watermarkAllocationCandidates).not.toHaveBeenCalled();
  }, 20_000);

  it("retains adopted unequal parts through the complete render and navigation overlay", async () => {
    const { file, record } = fixture(), before = structuredClone(record);
    preflight.decide = check => ({ accept: check.unequal,
      ...(check.balanced ? { survivingParts: [1, 2, 3] } : {}) });
    const result = await renderSealedPdf({ file, pageSealResults: [record], pagesWithText: [true],
      pageScalingStrategy: "watermark-sheets" });
    expect(result.sheetCount).toBe(0);
    expect(result.watermarkLayout[0]).toMatchObject({ pageAligned: true, errorCorrectionLevel: "H", gray: .90 });
    expect(result.watermarkLayout[0].entry ?? result.watermarkLayout[0].entryText).toBeTruthy();
    const unequal = preflight.checks.filter(check => check.unequal);
    expect(unequal.length).toBeGreaterThanOrEqual(3); // Candidate, complete render, navigation render.
    expect(unequal.every(check => JSON.stringify(check.seals) === JSON.stringify(result.pageSealStrings[0]))).toBe(true);
    expect(unequal.some(check => check.layout.entry || check.layout.entryText)).toBe(true);
    await expectSameSignedRecord(result.pageSealStrings[0]);
    expect((await PDFDocument.load(await result.blob.arrayBuffer())).getPageCount()).toBe(1);
    expect(record).toEqual(before);
  }, 30_000);

  it("restores the original transport and clean page when the complete render rejects an adopted allocation", async () => {
    const { file, record } = fixture(), before = structuredClone(record);
    let unequalChecks = 0;
    preflight.decide = check => ({ accept: check.unequal && unequalChecks++ === 0,
      ...(check.balanced ? { survivingParts: [1, 2, 3] } : {}) });
    const result = await renderSealedPdf({ file, pageSealResults: [record], pagesWithText: [true],
      pageScalingStrategy: "watermark-sheets" });
    expect(preflight.checks.filter(check => check.unequal)).toHaveLength(2);
    expect(result.watermarkLayout[0]).toBeNull();
    expect(result.pageSealStrings).toEqual([reference.seals]);
    expect(result.sheetCount).toBe(1);
    expect(result.sheetPages).toEqual([1]);
    const original = await verifyQRedSeals(reference.seals, reference.publicKey);
    expect(await verifySealCollection(result.sheetSeals, reference.publicKey)).toMatchObject([
      { status: "VALID", signature_valid: true, content: original.content, page_hash: original.page_hash },
    ]);
    const [originalPage, finalPage] = await Promise.all([raster(file), raster(result.blob)]);
    expect(finalPage.width).toBe(originalPage.width);
    expect(finalPage.height).toBe(originalPage.height);
    expect(finalPage.data.length).toBe(originalPage.data.length);
    expect(finalPage.data.every((value, index) => value === originalPage.data[index])).toBe(true);
    expect((await PDFDocument.load(await result.blob.arrayBuffer())).getPageCount()).toBe(2);
    expect(record).toEqual(before);
  }, 30_000);

  it("honors cancellation between unequal attempts without adopting or mutating transport", async () => {
    const { file, record } = fixture(), before = structuredClone(record), controller = new AbortController();
    preflight.decide = check => {
      if (check.unequal) controller.abort();
      return { accept: false, ...(check.balanced ? { survivingParts: [1, 2, 3] } : {}) };
    };
    await expect(tryStrongerWatermark(file, [record], 0, { signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(preflight.checks.filter(check => check.unequal)).toHaveLength(1);
    expect(watermarkAllocationCandidates).toHaveBeenCalledTimes(1);
    expect(record).toEqual(before);
  }, 30_000);
});

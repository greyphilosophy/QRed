import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { generateSigningKeyPair } from "../signingKeys.js";
import { verifySealCollection } from "../sealCollection.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { renderSealedPdf } from "./renderSealedPdf.js";
import { tryStrongerWatermark } from "./adaptiveWatermark.js";
import { extractPdfPageTexts, renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { scanPageAlignedImage } from "../qr/pageAlignedScan.js";

// Optical success is covered by the real raster/photo acceptance fixtures.
// Force only recovery outcomes here to exercise otherwise rare combinations
// of adopted transport, later rejection, and appended document backups.
const preflight = vi.hoisted(() => ({ mode: "accept", checks: [], accepted: 0, navigation: [] }));
vi.mock("./watermark.js", async importOriginal => {
  const real = await importOriginal();
  return { ...real,
    findEntryForWatermark: (file, boxes, options = {}) => {
      preflight.navigation.push(Boolean(options.textOnly));
      if (preflight.mode === "no-navigation" || (preflight.mode === "text-only-navigation" && !options.textOnly)) return null;
      return real.findEntryForWatermark(file, boxes, options);
    },
    checkWatermarks: async (_bytes, layouts, records) => {
      const failed = [];
      layouts.forEach((layout, index) => {
        if (!layout) return;
        const count = records[index].seals.length;
        const adaptive = layout.errorCorrectionLevel === "H" && count === 4;
        preflight.checks.push({ index, count, adaptive, seals: records[index].seals });
        if (preflight.mode === "partial" ? count < 4 :
            adaptive && (preflight.mode !== "rollback" || preflight.accepted++ === 0)) return;
        failed.push(index);
      });
      return failed;
    } };
});
vi.mock("./adaptiveWatermark.js", async importOriginal => {
  const real = await importOriginal();
  return { ...real, tryStrongerWatermark: vi.fn(real.tryStrongerWatermark) };
});

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const timestamp = "2026-12-01T00:00:00.000Z";
const record = (content, pageNumber = 1, pageCount = 1) => createQRedSeals({ ...keys, content,
  timestamp, encodingStrategy: "plaintext", maxPageSeals: 4096,
  pageContext: { pageNumber, pageCount, documentRoot: "ab".repeat(32) } });
async function source(pageCount = 1, size = [612, 792]) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) pdf.addPage(size).drawText(`Fictional page ${i + 1}`, { x: 54, y: 700, size: 11 });
  return new Blob([await pdf.save()], { type: "application/pdf" });
}
const raster = file => withPdfDocument(file, pdf => renderPdfPage(pdf, 1));

beforeEach(() => {
  preflight.mode = "accept"; preflight.checks = []; preflight.accepted = 0; preflight.navigation = [];
  vi.mocked(tryStrongerWatermark).mockClear();
});

describe("adaptive transport fallback accounting", () => {
  it.each(["no-navigation", "text-only-navigation"])("retains the complete watermark and instructed backup with %s", async mode => {
    preflight.mode = mode;
    const content = "a".repeat(2547);
    const file = await source(), first = await record(content), original = structuredClone(first);
    const result = await renderSealedPdf({ file, pageSealResults: [first], pagesWithText: [true],
      pageScalingStrategy: "watermark-sheets" });
    expect(result.watermarkLayout[0]).toMatchObject({ pageAligned: true, errorCorrectionLevel: "H", gray: .90 });
    expect(result.watermarkLayout[0].entry).toBeUndefined();
    expect(result.watermarkLayout[0].entryText).toBeUndefined();
    expect(preflight.navigation).toEqual([false]);
    expect(result.pageSealStrings[0]).toHaveLength(4);
    expect(result.sheetCount).toBe(1);
    expect(result.sheetPages).toEqual([1]);
    expect((await PDFDocument.load(await result.blob.arrayBuffer())).getPageCount()).toBe(2);
    const printed = scanPageAlignedImage(await raster(result.blob)).map(found => found.seal);
    expect(new Set(printed)).toEqual(new Set(result.pageSealStrings[0]));
    expect(await verifyQRedSeals(printed, keys.publicKey)).toMatchObject({ status: "VALID", content });
    expect(await verifySealCollection(result.sheetSeals, keys.publicKey))
      .toMatchObject([{ status: "VALID", content }]);
    expect((await extractPdfPageTexts(result.blob))[1]).toContain("Open QRed.org");
    expect(first).toEqual(original);
  }, 20_000);

  it("keeps all four adopted pieces in a mixed document's complete sheet backup", async () => {
    const records = await Promise.all([record("a".repeat(2547), 1, 2), record("Second signed page.", 2, 2)]);
    const original = structuredClone(records);
    const result = await renderSealedPdf({ file: await source(2), pageSealResults: records,
      pagesWithText: [true, false], pageScalingStrategy: "watermark-sheets" });
    expect(result.watermarkLayout[0]).toMatchObject({ pageAligned: true, errorCorrectionLevel: "H", gray: .90 });
    expect(result.pageSealStrings.map(seals => seals.length)).toEqual([4, 1]);
    expect(result.sheetPages).toEqual([1, 2]);
    expect(result.sheetCount).toBe(1);
    const signed = await verifyQRedSeals(original[0].seals, keys.publicKey);
    expect(await verifyQRedSeals(result.pageSealStrings[0], keys.publicKey))
      .toMatchObject({ status: "VALID", page_hash: signed.page_hash, content: signed.content });
    expect(await verifySealCollection(result.sheetSeals, keys.publicKey)).toMatchObject([
      { status: "VALID", page_number: 1, page_count: 2, page_hash: signed.page_hash, content: signed.content },
      { status: "VALID", page_number: 2, page_count: 2, content: "Second signed page." },
    ]);
    expect(records).toEqual(original);
    expect((await PDFDocument.load(await result.blob.arrayBuffer())).getPageCount()).toBe(3);
  }, 20_000);

  // If a later complete render rejects a previously tested candidate,
  // restore the original transport before trying the compact placement.
  it("restores the original record and clean page if a later render rejects an adopted candidate", async () => {
    preflight.mode = "rollback";
    const file = await source(), first = await record("a".repeat(2547)), original = structuredClone(first);
    const result = await renderSealedPdf({ file, pageSealResults: [first], pagesWithText: [true] });
    expect(preflight.checks.filter(check => check.adaptive)).toHaveLength(2);
    expect(result.watermarkLayout[0]).toBeNull();
    expect(result.pageSealStrings).toEqual([original.seals]);
    expect(result.sheetCount).toBe(1);
    expect(await verifySealCollection(result.sheetSeals, keys.publicKey))
      .toMatchObject([{ status: "VALID", content: "a".repeat(2547) }]);
    const [before, after] = await Promise.all([raster(file), raster(result.blob)]);
    expect(before.width === after.width && before.height === after.height &&
      before.data.every((value, index) => value === after.data[index])).toBe(true);
    expect(first).toEqual(original);
  }, 20_000);

  // The first overflow with raw hints now fits. Exercise both sides of
  // the packed limit so the backup still has to carry a fifth component.
  it.each([
    ["ML-DSA-65", "6", 8323, 8340],
    ["ML-DSA-44", "7", 9212, 9244],
  ])("routes an oversized %s record directly to the complete backup", async (algorithm, version, rawOverflow, limit) => {
    const pair = await generateSigningKeyPair(algorithm);
    const seal = (length, compactSignature = true) => createQRedSeals({ ...pair, content: "a".repeat(length),
      encodingStrategy: "plaintext", compactSignature,
      maxPageSeals: 4096, pageContext: { pageNumber: 1, pageCount: 1 } });
    expect((await seal(rawOverflow, false)).seals).toHaveLength(5);
    expect((await seal(rawOverflow)).seals).toHaveLength(4);
    const exact = await seal(limit);
    expect(exact).toMatchObject({ total_seals: 4, payload_bytes: 4 * 2953 });
    expect(await verifyQRedSeals(exact.seals, pair.publicKey)).toMatchObject({ status: "VALID", content: "a".repeat(limit) });
    const content = "a".repeat(limit + 1);
    const first = await seal(content.length);
    expect(first.seals).toHaveLength(5);
    expect(await verifyQRedSeals(first.seals.slice(0, 4), pair.publicKey)).toMatchObject({ status: "INCOMPLETE" });
    const result = await renderSealedPdf({ file: await source(1, [792, 1008]),
      pageSealResults: [first], pagesWithText: [true] });
    expect(preflight.checks).toEqual([]);
    expect(result.sheetCount).toBe(1);
    expect(await verifySealCollection(result.sheetSeals, pair.publicKey))
      .toMatchObject([{ status: "VALID", version, content }]);
  }, 20_000);

  // A sheet can expose only the first four of many chunks. Never turn
  // that incomplete subset into a purported complete four-part page.
  it("never repacks a first-four subset, and backs up every source chunk after partial placement", async () => {
    preflight.mode = "partial";
    const first = await record("a".repeat(12_000));
    expect(first.seals).toHaveLength(5);
    const result = await renderSealedPdf({ file: await source(1, [792, 1008]),
      pageSealResults: [first], pagesWithText: [true] });
    expect(tryStrongerWatermark).not.toHaveBeenCalled();
    expect(result.watermarkLayout[0].boxes).toHaveLength(3);
    expect(result.pageSealStrings).toEqual([first.seals]);
    expect(result.sheetCount).toBe(1);
    expect(await verifySealCollection(result.sheetSeals, keys.publicKey))
      .toMatchObject([{ status: "VALID", content: "a".repeat(12_000) }]);
  }, 20_000);
});

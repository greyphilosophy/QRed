import { readFileSync } from "node:fs";
import { PDFDocument, rgb } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { repackPageSeals } from "../sealRepacking.js";
import * as aligned from "../qr/pageAlignedScan.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { renderSealedPdf } from "./renderSealedPdf.js";
import { extractPdfPageTexts, renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { checkWatermarks, planPdfWatermarks, stampWatermarks, WATERMARK_GRAY } from "./watermark.js";
import { simulatePrintPhoto } from "./watermarkPreflight.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";

async function fixture(style, shade) {
  const lines = Array.from({ length: 12 }, (_, i) =>
    `Record ${i + 1}: Inspection complete. Reference DEMO-2037-${i + 1}.`);
  const pdf = await PDFDocument.create(), page = pdf.addPage([612, 792]);
  if (style === "rules") {
    for (let y = 140; y < 700; y += 14) {
      page.drawRectangle({ x: 54, y, width: 504, height: 5, color: rgb(shade, shade, shade) });
    }
  } else if (style === "banner") {
    page.drawRectangle({ x: 54, y: 600, width: 504, height: 100, color: rgb(shade, shade, shade) });
  }
  lines.forEach((line, i) => page.drawText(line, { x: 72, y: 680 - i * 42, size: 11 }));
  const content = lines.join("\n");
  const record = await createQRedSeals({ privateKey, publicKey, content,
    timestamp: "2026-10-31T12:00:00Z", pageContext: { pageNumber: 1, pageCount: 1 } });
  const file = new File([await pdf.save()], "synthetic-watermark-retry.pdf", { type: "application/pdf" });
  return { file, record, content };
}

async function trial(file, record, layout) {
  const pdf = await PDFDocument.load(await file.arrayBuffer());
  await stampWatermarks(pdf, [layout], [record]);
  return checkWatermarks(await pdf.save(), [layout], [record]);
}

function photograph(image) {
  const softened = simulatePrintPhoto(image), border = 60;
  const width = image.width + 2 * border, height = image.height + 2 * border;
  const data = new Uint8ClampedArray(width * height * 4).fill(51);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (let y = 0; y < image.height; y++) {
    data.set(softened.data.subarray(y * image.width * 4, (y + 1) * image.width * 4),
      ((y + border) * width + border) * 4);
  }
  // The decoder gets pixels only, without the PDF bounds or expected seal.
  return { data, width, height };
}

describe("full-page watermark retries", () => {
  it("rejects a faint seal that still survives both PDF-bounded scans with a covered corner", async () => {
    // A logo can obscure a finder while the PDF still supplies perfect page
    // geometry. Passing both PDF scans alone must not approve this print.
    const pdf = await PDFDocument.create(), page = pdf.addPage([612, 792]);
    page.drawRectangle({ x: 54, y: 689, width: 45, height: 49, color: rgb(.1, .1, .1) });
    page.drawRectangle({ x: 54, y: 520, width: 504, height: 18, color: rgb(.1, .1, .1) });
    page.drawText("Example award.", { x: 166, y: 680, size: 13 });
    const record = await createQRedSeals({ privateKey, publicKey, content: "Example award. ".repeat(42),
      encodingStrategy: "plaintext", timestamp: "2026-10-31T12:00:00Z", pageContext: { pageNumber: 1, pageCount: 1 } });
    const layout = { pageAligned: true, boxes: [{ x: 54, y: 54, width: 504, height: 684 }] };
    const file = new Blob([await pdf.save()]);
    expect(await trial(file, record, layout)).toEqual([]);
    const faint = { ...layout, gray: .975 };
    const copy = await PDFDocument.load(await file.arrayBuffer());
    await stampWatermarks(copy, [faint], [record]);
    const reasons = [];
    expect(await checkWatermarks(await copy.save(), [faint], [record],
      { onFailure: (_, reason) => reasons.push(reason) })).toEqual([0]);
    expect(reasons).toEqual(["The watermark did not survive simulated low-contrast photography."]);
    // A backup can retain just one surviving quadrant. Its part count alone
    // does not mean the remaining QR fills the entire sheet.
    const parts = await repackPageSeals(record.seals);
    expect(await trial(file, { seals: [parts[3]] }, { pageAligned: true,
      boxes: [{ x: 306, y: 54, width: 252, height: 342 }] })).toEqual([]);
  }, 30_000);

  it("reports only parts independently recovered from both full-page renders", async () => {
    // An easy clean render can hide a print failure. Allocation must retry
    // every part missing from either scan, using the original part indexes.
    const directory = "../tests/fixtures/content-aware-watermark/";
    const reference = JSON.parse(readFileSync(directory + "expected.json", "utf8"));
    const source = readFileSync(directory + reference.source.file);
    const seals = await repackPageSeals(reference.seals);
    const [layout] = await planPdfWatermarks(new Blob([source]), [{ seals }], [0],
      { omitEntry: true, errorCorrectionLevel: "H" });
    expect(layout.pageAligned).toBe(true);
    const pdf = await PDFDocument.load(source, { updateMetadata: false });
    await stampWatermarks(pdf, [layout], [{ seals }]);
    const bytes = await pdf.save({ updateFieldAppearances: false });
    const clean = await withPdfDocument(new Blob([bytes]), doc => renderPdfPage(doc, 1));
    const softened = simulatePrintPhoto(clean);

    // This fixture naturally loses part 0 only after softening. Drop a
    // different real result from the clean scan to exercise both directions.
    const baseline = vi.fn();
    expect(await checkWatermarks(bytes, [layout], [{ seals }], { onPartial: baseline })).toEqual([0]);
    expect(baseline).toHaveBeenCalledExactlyOnceWith(0, [1, 2, 3], layout);
    const scan = aligned.scanPageAlignedImage;
    const scanner = vi.spyOn(aligned, "scanPageAlignedImage").mockImplementationOnce((image, options) => {
      const found = scan(image, options);
      expect(found.map(item => item.seal).sort()).toEqual([...seals].sort());
      return found.filter(item => item.seal !== seals[2]);
    });
    try {
      const onPartial = vi.fn();
      expect(await checkWatermarks(bytes, [layout], [{ seals }], { onPartial })).toEqual([0]);
      expect(scanner).toHaveBeenCalledTimes(2);
      // Crops or placement metadata would give the camera decoder a hint.
      // Check the complete rendered pixels and the whole-page degradation.
      for (const [i, expected] of [clean, softened].entries()) {
        const [image, options] = scanner.mock.calls[i];
        expect([image.width, image.height]).toEqual([clean.width, clean.height]);
        expect(image.data.length).toBe(expected.data.length);
        expect(image.data.every((value, j) => value === expected.data[j])).toBe(true);
        expect(options).toEqual({ shouldContinue: expect.any(Function) });
      }
      expect(onPartial).toHaveBeenCalledExactlyOnceWith(0, [1, 3], layout);
    } finally {
      scanner.mockRestore();
    }
  }, 30_000);

  it.each([["rules", .94], ["banner", .90]])(
    "retains the full-page footprint over pale %s that need more contrast", async (style, shade) => {
      const { file, record, content } = await fixture(style, shade);
      const [initial] = await planPdfWatermarks(file, [record]);
      expect(initial.pageAligned).toBe(true);
      // Real regression: the light rectangle fails, while its unchanged
      // geometry at the established stronger ink passes the same preflight.
      expect(await trial(file, record, initial)).toEqual([0]);
      expect(await trial(file, record, { ...initial, gray: .87 })).toEqual([]);
      const result = await renderSealedPdf({ file, pageSealResults: [record], pagesWithText: [true] });
      expect(result.watermarkLayout[0]).toMatchObject({ pageAligned: true, boxes: initial.boxes, gray: .87 });
      // The stronger watermark survives, but its navigation QR does not.
      // Keep the original page and supply instructions on a complete backup.
      expect(result.watermarkLayout[0].entry).toBeUndefined();
      expect(result.watermarkLayout[0].entryText).toBeUndefined();
      expect(result.sheetCount).toBe(1);
      expect(result.sheetPages).toEqual([1]);
      expect(result.footerPages).toEqual([]);
      expect(result.pageSealStrings).toEqual([record.seals]);
      const output = await PDFDocument.load(await result.blob.arrayBuffer());
      expect(output.getPageCount()).toBe(2);
      expect(output.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
      const textByPage = await extractPdfPageTexts(result.blob);
      expect(textByPage).toHaveLength(2);
      expect(textByPage[0].match(/\S+/gu)).toEqual(content.match(/\S+/gu));
      expect(textByPage[0]).not.toContain("Verify at qred.org");
      for (const instruction of ["Open QRed.org", "Scan the seals", "Photo the pages"]) {
        expect(textByPage[1]).toContain(instruction);
      }
      await withPdfDocument(result.blob, async pdf => {
        const image = await renderPdfPage(pdf, 1);
        const recovered = aligned.scanPageAlignedImage(photograph(image)).map(result => result.seal);
        expect(recovered).toEqual(record.seals);
        await expect(verifyQRedSeals(recovered, publicKey))
          .resolves.toMatchObject({ status: "VALID", signature_valid: true, content });
        const backup = await scanPdfPage(await renderPdfPage(pdf, 2), { pageAligned: false });
        expect(backup.limited).toBe(false);
        expect([...backup.seals].sort()).toEqual([...result.sheetSeals].sort());
        await expect(verifySealCollection(backup.seals, publicKey)).resolves.toMatchObject([
          { status: "VALID", signature_valid: true, content, seal_sheet: true, page_number: 1, page_count: 1 },
        ]);
      });
    }, 60000);

  it("keeps the lighter ink when the first full-page render already passes", async () => {
    const { file, record } = await fixture("plain");
    const result = await renderSealedPdf({ file, pageSealResults: [record], pagesWithText: [true] });
    const layout = result.watermarkLayout[0];
    expect(layout.pageAligned).toBe(true);
    expect(layout.gray ?? WATERMARK_GRAY).toBe(.90);
    expect(layout.entry).toBeTruthy();
    expect(layout.entryText).toBeUndefined();
    expect(result.sheetCount).toBe(0);
  }, 20000);

  it("tries stronger correction at light ink before shrinking a failed full-page watermark", async () => {
    const { file, record, content } = await fixture("banner", .86);
    const [initial] = await planPdfWatermarks(file, [record]);
    for (const gray of [.90, .87]) {
      expect(await trial(file, record, { ...initial, gray })).toEqual([0]);
    }
    const result = await renderSealedPdf({ file, pageSealResults: [record], pagesWithText: [true] });
    const layout = result.watermarkLayout[0];
    expect(layout).toBeTruthy();
    expect(layout.pageAligned).toBe(true);
    expect(layout.errorCorrectionLevel).toBe("H");
    expect(layout.boxes).toEqual(initial.boxes);
    expect(layout.gray ?? WATERMARK_GRAY).toBe(.90);
    expect(layout.entry).toBeTruthy();
    expect(layout.entryText).toBeUndefined();
    expect(result.sheetCount).toBe(0);
    await withPdfDocument(result.blob, async pdf => {
      const scanned = await scanPdfPage(await renderPdfPage(pdf, 1));
      expect(scanned.seals).toEqual(record.seals);
      await expect(verifyQRedSeals(scanned.seals, publicKey)).resolves.toMatchObject({ status: "VALID", content });
    });
  }, 60000);
});

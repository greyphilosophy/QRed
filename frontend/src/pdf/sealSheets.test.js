import { degrees, PageSizes, PDFDocument, rgb } from "pdf-lib";
import { Buffer } from "node:buffer";
import { expect, it, vi } from "vitest";
import { sealPdfInBrowser } from "../pdfClientSeal.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifySealCollection } from "../sealCollection.js";
import { decodePhoto } from "../qr/decodePhoto.js";
import { scanPdfPage, scanPdfSeals } from "../verifier/scanPdf.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { renderSealedPdf } from "./renderSealedPdf.js";
import jsQR from "jsqr";
import { ENTRY_URL } from "./navigationQr.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const asFile = async pdf => new File([await pdf.save()], "fixture.pdf", { type: "application/pdf" });
const imageOf = (file, number, scale = 2) => withPdfDocument(file, pdf => renderPdfPage(pdf, number, scale, { reference: true }));
const samePixels = (a, b) => a.width === b.width && a.height === b.height && Buffer.from(a.data).equals(Buffer.from(b.data));

it("preserves original pages, forms and annotations and reads a whole sheet before comparing each original", async () => {
  const pdf = await PDFDocument.create();
  const front = pdf.addPage(PageSizes.A4);
  front.drawText("DRAFT", { x: 130, y: 200, size: 56, rotate: degrees(35), color: rgb(.82, .82, .82) });
  const field = pdf.getForm().createTextField("Amount");
  field.setText("12.34");
  field.addToPage(front, { x: 90, y: 700, width: 150, height: 25 });
  const second = pdf.addPage([390, 510]);
  second.drawCircle({ x: 140, y: 190, size: 30 });
  second.setCropBox(21, 33, 340, 420);
  second.setRotation(degrees(90));
  const file = await asFile(pdf);
  const { blob, sheetCount, sheetPages, flattenedFieldCount, sheetSeals } = await sealPdfInBrowser({ file, ...keys, pageScalingStrategy: "seal-sheets" });
  expect([sheetCount, sheetPages, flattenedFieldCount]).toEqual([1, [1, 2], 0]);
  const out = await PDFDocument.load(await blob.arrayBuffer());
  expect(out.getForm().getTextField("Amount").getText()).toBe("12.34");
  expect(out.getPageCount()).toBe(3);
  expect(out.getPage(2).getSize().width).toBeCloseTo(PageSizes.A4[0]);
  const originals = await Promise.all([imageOf(file, 1), imageOf(file, 2)]);
  for (const [index, original] of originals.entries()) expect(samePixels(original, await imageOf(blob, index + 1))).toBe(true);
  const sheet = await imageOf(blob, 3);
  const action = decodePhoto(sheet, { returnPayload: true, maxDurationMs: 30_000 });
  expect(action.texts?.sort()).toEqual([...sheetSeals].sort());
  const verified = await verifySealCollection(action.texts.reverse(), keys.publicKey);
  expect(verified.map(p => [p.status, p.page_number, p.page_count, p.seal_sheet])).toEqual([
    ["VALID", 1, 2, true], ["VALID", 2, 2, true]]);
  expect(verified[0].content).toContain("12.34");
  expect(verified[1].evidence.visual).toBeTruthy();
  const compared = [];
  const summary = await scanPdfSeals(blob, {
    onSeal: (seal, image) => { expect(decodeSeal(seal).seal_sheet).toBe(true); expect(image).toBeNull(); },
    onOriginalPage: (seal, image, { documentId }) => {
      expect(decodeSeal(seal).document_bundle).toBe(true);
      const page = verified.find(p => p.document_id === documentId).page_number;
      expect(samePixels(originals[page - 1], image)).toBe(true);
      compared.push(page);
    },
  });
  expect(compared.sort()).toEqual([1, 2]);
  expect(summary).toMatchObject({ originalPages: [1, 2], missingPages: [], failedPages: [], sealCount: sheetSeals.length });
}, 120_000);

// The signing time changes the QR modules. On this same page, one pattern
// passes preflight with navigation and another needs the instruction on a
// backup sheet. Keep the readable watermark in both cases.
async function sealFridayPage(timestamp) {
  const pdf = await PDFDocument.create();
  pdf.addPage(PageSizes.Letter).drawText("Pay on Friday", { x: 60, y: 705, size: 14 });
  const file = await asFile(pdf);
  vi.setSystemTime(new Date(timestamp));
  try {
    return { pdf, result: await sealPdfInBrowser({ ...keys, file }) };
  } finally {
    vi.useRealTimers();
  }
}

it("retains a readable watermark and supplies missing navigation on a signed sheet", async () => {
  const { result } = await sealFridayPage("2026-12-10T19:05:50.000Z");
  const [layout] = result.watermarkLayout;
  expect(layout).toBeTruthy();
  expect(layout.entry).toBeUndefined();
  expect(layout.entryText).toBeUndefined();
  expect(result.sheetCount).toBe(1);
  expect(result.sheetPages).toEqual([1]);
  const original = await scanPdfPage(await imageOf(result.blob, 1));
  expect(original.seals).toEqual(result.pageSealStrings[0]);
  await expect(verifyQRedSeals(original.seals, keys.publicKey))
    .resolves.toMatchObject({ status: "VALID", signature_valid: true });
  const sheet = await imageOf(result.blob, 2);
  expect(jsQR(sheet.data.slice(0, sheet.width * 320 * 4), sheet.width, 320)?.data).toBe(ENTRY_URL);
  const { seals } = await scanPdfPage(sheet, { pageAligned: false });
  expect(seals).toEqual(result.sheetSeals);
  const verified = await verifySealCollection(seals, keys.publicKey);
  expect(verified).toMatchObject([{ status: "VALID", signature_valid: true, page_number: 1, page_count: 1, seal_sheet: true }]);
  expect(verified[0].content).toContain("Pay on Friday");
}, 60_000);

it("watermarks by default and adds sheets only for overflow", async () => {
  const { pdf, result: allFit } = await sealFridayPage("2026-12-10T19:05:50.217Z");
  expect(allFit.watermarkLayout[0].entry).toBeTruthy();
  expect(allFit.sheetCount).toBe(0);
  expect((await PDFDocument.load(await allFit.blob.arrayBuffer())).getPageCount()).toBe(1);
  pdf.addPage(PageSizes.Letter).drawCircle({ x: 80, y: 80, size: 40 });
  const file = await asFile(pdf);
  const mixed = await sealPdfInBrowser({ ...keys, file });
  expect(mixed.sheetPages).toEqual([1, 2]);
  expect(mixed.watermarkLayout.map(Boolean)).toEqual([true, false]);
  expect(samePixels(await imageOf(file, 2), await imageOf(mixed.blob, 2))).toBe(true);
  const onSheet = await scanPdfPage(await imageOf(mixed.blob, 3), { pageAligned: false });
  expect(onSheet.seals).toHaveLength(1);
  expect((await verifySealCollection(onSheet.seals, keys.publicKey)).map(page => [page.status, page.page_number, page.seal_sheet]))
    .toEqual([["VALID", 1, true], ["VALID", 2, true]]);
}, 60_000);

it("backs up the full signed page when only some watermark pieces fit", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 340]).drawText("Page with little room", { x: 25, y: 306, size: 10 });
  const record = await createQRedSeals({ ...keys, content: "Original text. ".repeat(210), encodingStrategy: "plaintext",
    preferFourQrPage: true, pageContext: { pageNumber: 1, pageCount: 1 } });
  expect(record.seals).toHaveLength(4);
  const result = await renderSealedPdf({ file: await asFile(pdf), pageSealResults: [record], pagesWithText: [true], pageScalingStrategy: "watermark-sheets" });
  expect(result.watermarkLayout[0].boxes.length).toBeGreaterThan(0);
  expect(result.watermarkLayout[0].boxes.length).toBeLessThan(4);
  const original = await scanPdfPage(await imageOf(result.blob, 1));
  const sheet = await scanPdfPage(await imageOf(result.blob, 2), { pageAligned: false });
  expect(original.seals.length).toBeGreaterThan(0);
  expect(original.seals.length).toBeLessThan(4);
  const pages = await verifySealCollection(sheet.seals, keys.publicKey);
  expect(pages).toHaveLength(1);
  expect(pages[0]).toMatchObject({ status: "VALID", page_number: 1, content: "Original text. ".repeat(210).trim() });
  const all = await verifySealCollection([...sheet.seals, ...record.seals], keys.publicKey);
  expect(all).toHaveLength(1);
  expect(all[0].status).toBe("VALID");
}, 120_000);

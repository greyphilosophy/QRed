import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sealPdfInBrowser } from "../pdfClientSeal.js";
import { verifySealCollection } from "../sealCollection.js";
import { inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "./finalPdfReceipt.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { resolveLayouts } from "./pageLayouts.js";

beforeEach(() => vi.setSystemTime(new Date("2026-10-22T06:00:00Z")));
afterEach(() => vi.useRealTimers());

const keys = {
  privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q",
};

async function fixture(texts) {
  const pdf = await PDFDocument.create();
  for (const text of texts) {
    const page = pdf.addPage([612, 792]);
    if (text) page.drawText(text, { x: 54, y: 700, size: 16 });
  }
  return new File([await pdf.save()], "fictional-packet.pdf", { type: "application/pdf" });
}

const visible = { mode: "visible", box: { x: 270, y: 430, size: 216 } };
const sheet = { mode: "seal-sheets" };
const footer = { mode: "legal-footer" };

it("preserves inherited policies, snapshots coordinates, and rejects invalid overrides", () => {
  const choices = { 2: { mode: "pale", box: { ...visible.box } }, 3: { mode: "watermark" } };
  const resolved = resolveLayouts(3, "automatic", choices);
  choices[2].box.x = 1;
  expect(resolved[0]).toMatchObject({ footer: true, watermark: true, strict: false });
  expect(resolved[1]).toMatchObject({ manual: true, choice: { box: visible.box }, maxPageSeals: 1 });
  expect(resolved[2]).toMatchObject({ footer: false, strict: true });
  expect(() => resolveLayouts(2, "automatic", choices)).toThrow(/no longer exists/);
  expect(() => resolveLayouts(1, "automatic", { 1: { mode: "ignore" } })).toThrow(/Invalid/);
});

it("collects failed placements in page order, reuses unchanged OCR, and authenticates the repaired packet", async () => {
  const file = await fixture(["Invoice 713", "Parts 14", "Shipping 23", ""]);
  const preparationCache = {};
  const recognized = [];
  const seal = pageLayouts => sealPdfInBrowser({ file, ...keys, pageLayouts, preparationCache,
    onProgress: update => { if (update.stage === "recognizing") recognized.push(update.pageNumber); } });
  // Falling back to a sheet on a manually chosen position would hide a failed
  // placement, even when another page explicitly needs a backup sheet.
  const bad = { 1: { mode: "visible", box: { x: 30, y: 40, size: 210 } },
    2: footer, 3: { mode: "pale", box: { x: 20, y: 30, size: 18 } }, 4: { mode: "watermark" } };
  await expect(seal(bad)).rejects.toMatchObject({ pageProblems: [
    { pageNumber: 1, reason: expect.stringMatching(/overlap/) },
    { pageNumber: 3, reason: expect.stringMatching(/at least/) },
    { pageNumber: 4, reason: expect.stringMatching(/extractable text/) },
  ] });
  expect(recognized).toEqual([1, 2, 3]);
  recognized.length = 0;
  const result = await seal({ 1: visible, 2: footer, 3: sheet, 4: sheet });
  expect(recognized).toEqual([3]);
  expect(result.footerPages).toEqual([2]);
  expect(result.sheetCount).toBe(1);
  const observed = await withPdfDocument(result.blob, async doc => {
    expect(doc.numPages).toBe(5);
    const first = await renderPdfPage(doc, 1), second = await renderPdfPage(doc, 2);
    expect(first.bounds.height).toBe(792);
    expect(second.bounds.height).toBe(1008);
    for (const [index, image] of [first, second].entries()) {
      const scanned = await scanPdfPage(image);
      expect(scanned.seals).toEqual(result.pageSealStrings[index]);
    }
    return (await scanPdfPage(await renderPdfPage(doc, 5), { pageAligned: false })).seals;
  });
  const verifiedPages = await verifySealCollection(observed, keys.publicKey);
  expect(verifiedPages.map(p => [p.page_number, p.status])).toEqual([1, 2, 3, 4].map(n => [n, "VALID"]));
  expect(verifiedPages[0].content).toContain("Invoice 713");
  const receipt = inspectFinalPdfReceipt(new Uint8Array(await result.blob.arrayBuffer()));
  expect(await verifyFinalPdfReceipt(receipt, { publicKey: keys.publicKey, verifiedPages })).toMatchObject({ status: "matched" });
}, 90000);

it("keeps a first-page QR and inherited watermark on their original pages and isolates a replacement file", async () => {
  const preparationCache = {};
  const options = { ...keys, preparationCache, pageLayouts: { 1: visible } };
  const file = await fixture(["Delivery 503", "Approved 2037"]);
  const result = await sealPdfInBrowser({ ...options, file });
  expect(result.watermarkLayout.map(Boolean)).toEqual([false, true]);
  expect(result.sheetCount).toBe(0);
  const first = await withPdfDocument(result.blob, doc => renderPdfPage(doc, 1));
  expect((await scanPdfPage(first)).seals).toEqual(result.pageSealStrings[0]);
  const onProgress = vi.fn();
  const replacement = await sealPdfInBrowser({ ...options, file: await fixture(["Delivery 509", "Approved 2037"]), onProgress });
  expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ stage: "recognizing", pageNumber: 1 }));
  const [newPage] = await verifySealCollection(replacement.pageSealStrings.flat(), keys.publicKey);
  expect(newPage.content).toContain("Delivery 509");
}, 90000);

it("reports narrow receipts and short pages together before their footer codes can be clipped", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  pdf.addPage([144, 432]);
  pdf.addPage([432, 198]);
  const file = new File([await pdf.save()], "fictional-receipts.pdf", { type: "application/pdf" });
  const smaller = { mode: "shrink-footer" };
  await expect(sealPdfInBrowser({ file, ...keys, pageLayouts: { 1: sheet, 2: smaller, 3: smaller } }))
    .rejects.toMatchObject({ pageProblems: [
      { pageNumber: 2, reason: expect.stringMatching(/narrow/) },
      { pageNumber: 3, reason: expect.stringMatching(/short/) },
    ] });
}, 15000);

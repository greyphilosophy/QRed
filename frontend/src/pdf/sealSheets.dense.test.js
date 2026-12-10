import { PageSizes, PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { verifyQRedSeals } from "../qredVerifier.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifySealCollection } from "../sealCollection.js";
import { decodePhoto } from "../qr/decodePhoto.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { renderSealedPdf } from "./renderSealedPdf.js";
import { appendSealSheets } from "./sealSheets.js";
import { sealSheetString } from "../sealFormat.js";
import { createQRedQrSymbol } from "../qredQr.js";
import jsQR from "jsqr";
import { ENTRY_URL } from "./navigationQr.js";
import * as footerScanner from "../qr/footerSealScan.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const asFile = async pdf => new File([await pdf.save()], "fixture.pdf", { type: "application/pdf" });
const imageOf = (file, number, scale = 2) => withPdfDocument(file, pdf => renderPdfPage(pdf, number, scale, { reference: true }));

it.each([
  ["Letter", PageSizes.Letter, 1], ["A4", PageSizes.A4, 2],
  ["Letter", PageSizes.Letter, 3], ["A4", PageSizes.A4, 4],
  ["Letter", PageSizes.Letter, 5], ["Letter", PageSizes.Letter, 6],
  ["A4", PageSizes.A4, 6], ["Letter", PageSizes.Letter, 7], ["A4", PageSizes.A4, 8],
])("reads every dense seal and the start QR from adaptive %s sheets (%j) with %i codes", async (_name, size, count) => {
  const pdf = await PDFDocument.create();
  pdf.addPage(size).drawText("Fictional seal-sheet layout test", { x: 54, y: 700, size: 12 });
  const entries = [];
  for (let index = 0; index < count; index++) {
    const record = await createQRedSeals({ ...keys, content: `Synthetic record ${index + 1}. ` + "Dense printed seal. ".repeat(140),
      encodingStrategy: "plaintext", timestamp: "2026-01-01T00:00:00.000Z", pageContext: { pageNumber: 1, pageCount: 1 } });
    expect(record.seals).toHaveLength(1);
    const seal = sealSheetString(record.seals[0]);
    expect(createQRedQrSymbol(seal).version).toBeGreaterThanOrEqual(38);
    entries.push({ pageNumber: 1, part: 0, total: 1, seal });
  }
  const result = await appendSealSheets(await pdf.save(), entries, 1);
  expect(result.sheetCount).toBe(Math.ceil(count / 6));
  const file = new Blob([result.bytes], { type: "application/pdf" });
  for (let sheet = 0; sheet < result.sheetCount; sheet++) {
    const expected = entries.slice(sheet * 6, sheet * 6 + 6).map(entry => entry.seal).sort();
    const image = await imageOf(file, sheet + 2);
    // Phone decoding receives only page pixels, with no known QR positions or
    // PDF bounds. This catches the integration risk of changing the layout.
    const photo = decodePhoto({ data: image.data, width: image.width, height: image.height },
      { returnPayload: true, maxDurationMs: 30_000 });
    // On six-code sheets, losing diagonal connections can split the ink
    // clusters within a symbol and leave the photo missing signed records.
    expect(photo.texts?.sort()).toEqual(expected);
    // Force a partial first pass on a six-code sheet. The real fallback must
    // recover the remaining two instead of treating four as a complete sheet.
    const partialFooter = count === 6 && _name === "A4";
    const scanFooter = footerScanner.scanFooterSeals;
    const spy = partialFooter ? vi.spyOn(footerScanner, "scanFooterSeals").mockImplementationOnce((...args) => {
      const codes = scanFooter(...args);
      expect(codes).toHaveLength(6);
      return codes.slice(0, 4);
    }) : null;
    let scanned;
    try {
      scanned = await scanPdfPage(image, { pageAligned: !partialFooter });
      if (spy) expect(spy).toHaveBeenCalledOnce();
    } finally { spy?.mockRestore(); }
    expect(scanned.limited).toBe(false);
    expect(scanned.seals.sort()).toEqual(expected);
    for (const seal of photo.texts) {
      expect(await verifyQRedSeals([seal], keys.publicKey)).toMatchObject({ status: "VALID", page_number: 1, seal_sheet: true });
    }
    // A normal phone camera must decode the navigation code independently of
    // QRed. Test the actual printed start panel, including its label/background.
    const header = new Uint8ClampedArray(image.width * 160 * 2 * 4);
    header.set(image.data.subarray(0, header.length));
    expect(jsQR(header, image.width, 320)?.data).toBe(ENTRY_URL);
    await withPdfDocument(file, async parsed => {
      const page = await parsed.getPage(sheet + 2);
      const text = (await page.getTextContent()).items.map(item => item.str).join(" ");
      expect(text).toContain("Open QRed.org");
      expect(text).toContain("with your phone camera.");
      expect(text).toContain("or one seal at a time.");
      expect(text).toContain("original document page.");
      expect(text).not.toContain("Original page");
      expect(text).not.toMatch(/Seal \d+ of \d+/);
      expect(text).not.toContain("Follow QRed's prompts");
      expect(text).toContain(`Seal sheet ${sheet + 1} of ${result.sheetCount}`);
      // Text bounds also catch header collisions on narrower A4 sheets.
      const instructionItems = (await page.getTextContent()).items.filter(item => item.str && item.transform[5] > size[1] - 150);
      for (const item of instructionItems) expect(item.transform[4] + item.width).toBeLessThanOrEqual(size[0] - 54);
    });
  }
}, 120_000);

it("paginates a dense original across multiple sheets and keeps its original page count", async () => {
  const pdf = await PDFDocument.create(), page = pdf.addPage(PageSizes.Letter);
  page.drawText("Fictional dense document bundle", { x: 54, y: 700 });
  let seed = 13579;
  const content = Array.from({ length: 25_000 }, () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return String.fromCharCode(33 + ((seed >>> 0) % 90));
  }).join("");
  const record = await createQRedSeals({ ...keys, content, maxPageSeals: 4096, pageContext: { pageNumber: 1, pageCount: 1 } });
  const result = await renderSealedPdf({ file: await asFile(pdf), pageSealResults: [record], pagesWithText: [true], pageScalingStrategy: "seal-sheets" });
  expect(result.sheetSeals.length).toBeGreaterThan(6);
  expect(result.sheetCount).toBe(Math.ceil(result.sheetSeals.length / 6));
  expect(result.sheetCount).toBeGreaterThan(1);
  const output = await PDFDocument.load(await result.blob.arrayBuffer());
  expect(output.getPageCount()).toBe(1 + result.sheetCount);
  const scans = [];
  for (let number = output.getPageCount(); number >= 2; number--) {
    const decoded = await scanPdfPage(await imageOf(result.blob, number), { pageAligned: false });
    scans.push(...decoded.seals);
  }
  expect(scans.sort()).toEqual([...result.sheetSeals].sort());
  expect(await verifySealCollection(scans, keys.publicKey)).toMatchObject([{ status: "VALID", page_number: 1, page_count: 1, content }]);
}, 180_000);

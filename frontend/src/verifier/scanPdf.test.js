import { PDFDocument, degrees, setTextRenderingMode, TextRenderingMode } from "pdf-lib";
import { Buffer } from "node:buffer";
import QRCode from "qrcode";
import { describe, expect, it } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { qrPngBytes, sealPdfInBrowser } from "../pdfClientSeal.js";
import { verifySealCollection } from "../sealCollection.js";
import { renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { pdfScanSummary, regionIsPureWhiteRgb, scanPdfPage, scanPdfSeals } from "./scanPdf.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";

async function fixture({ includeOrdinary = true } = {}) {
  const groups = await Promise.all(["Example multipart content. ".repeat(120), "Second page"].map((content, index) =>
    createQRedSeals({ content, privateKey, publicKey, encodingStrategy: "plaintext",
      timestamp: "2026-10-24T12:00:00Z",
      pageContext: { pageNumber: index + 1, pageCount: 2, documentRoot: "a1".repeat(32) } })));
  expect(groups[0].seals.length).toBeGreaterThan(1);
  const pdf = await PDFDocument.create();
  for (let index = 0; index < groups.length; index++) {
    const page = pdf.addPage([612, 792]);
    const values = index === 0 ? groups[index].seals : [groups[index].seals[0], groups[index].seals[0]];
    for (let part = 0; part < values.length; part++) {
      const image = await pdf.embedPng(await qrPngBytes(values[part]));
      page.drawImage(image, { x: 30 + part * 270, y: 40, width: 250, height: 250 });
    }
    if (includeOrdinary) {
      page.drawImage(await pdf.embedPng(await QRCode.toBuffer(index ? "https://qred.org/" : "https://example.org/ordinary")),
        { x: 420, y: 600, width: 100, height: 100 });
    }
    if (index === 1) { page.setCropBox(12, 12, 588, 768); page.setRotation(degrees(90)); }
  }
  pdf.addPage([300, 300]);
  // A payload in metadata is not a visible seal, and must never be collected.
  pdf.setSubject(groups[0].seals[0]);
  return { file: new File([await pdf.save()], "synthetic-verification.pdf", { type: "application/pdf" }), groups };
}

describe("loading PDF seals locally", () => {
  it("warns about invisible and transparent text separately from optical seal discovery", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 200]).drawText("Visible", { x: 20, y: 100 });
    const hidden = pdf.addPage([200, 200]);
    hidden.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
    hidden.drawText("Invisible", { x: 20, y: 100 });
    pdf.addPage([200, 200]).drawText("Transparent", { x: 20, y: 100, opacity: 0 });
    const summary = await scanPdfSeals(new Blob([await pdf.save()]));
    expect(summary.hiddenTextPages).toEqual([2, 3]);
    expect(summary.failedPages).toEqual([]);
    expect(pdfScanSummary(summary)).toContain("Invisible text on PDF page(s) 2, 3");
  });
  it("reads every visible QR part across pages, skips unrelated codes, deduplicates, and reports an unsealed page", async () => {
    const { file, groups } = await fixture();
    const seals = [], progress = [];
    const summary = await scanPdfSeals(file, {
      onSeal: (seal, image, { pdfPageNumber }) => {
        seals.push(seal); expect(image.data.length).toBe(image.width * image.height * 4);
        expect(pdfPageNumber).toBe(groups.findIndex(group => group.seals.includes(seal)) + 1);
      },
      onProgress: value => progress.push(value.pageNumber),
    });
    expect(seals).toHaveLength(groups.flatMap(group => group.seals).length);
    expect(new Set(seals)).toEqual(new Set(groups.flatMap(group => group.seals)));
    expect(summary).toEqual({ pageCount: 3, pagesWithSeals: 2, sealCount: seals.length, missingPages: [3], failedPages: [] });
    expect(progress).toEqual([1, 2, 3]);
    const results = await verifySealCollection(seals, publicKey);
    expect(results.map(result => [result.status, result.page_number])).toEqual([["VALID", 1], ["VALID", 2]]);
    expect(results.every(page => page.testSigner)).toBe(true);
    expect(pdfScanSummary(summary)).toContain("No readable seal on PDF page(s): 3.");
  }, 90000);

  it("stops before collecting more QR parts when cancelled", async () => {
    const { file } = await fixture();
    const controller = new AbortController();
    const seals = [];
    await expect(scanPdfSeals(file, { signal: controller.signal,
      onSeal: seal => { seals.push(seal); controller.abort(); },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(seals).toHaveLength(1);
  }, 30000);

  it("rejects a malformed PDF without returning a verification result", async () => {
    await expect(scanPdfSeals(new File(["not a PDF"], "broken.pdf"))).rejects.toThrow();
  });
});

describe("full-resolution original raster reuse after real appended seal recovery", () => {
  it("keeps authenticated source pixels while avoiding a second render", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText("Fictional original page for an appended seal sheet", { x: 40, y: 710 });
    const original = new File([await pdf.save()], "synthetic-original.pdf", { type: "application/pdf" });
    const result = await sealPdfInBrowser({ file: original, privateKey, publicKey,
      pageScalingStrategy: "seal-sheets" });
    expect(result.sheetCount).toBeGreaterThan(0);
    const timing = [], observed = [];
    const scan = await scanPdfSeals(result.blob, {
      onTiming: event => timing.push(event),
      onOriginalPage: (_seal, image, { pdfPageNumber }) => {
        expect(image.data.length).toBe(image.width * image.height * 4);
        observed.push(pdfPageNumber);
      },
    });
    expect(scan.failedPages).toEqual([]);
    expect(scan.originalPages).toEqual([1]);
    expect(observed).toEqual([1]);
    expect(timing.filter(item => item.stage === "pdf-original-raster-cache-hit")).toHaveLength(1);
    expect(timing.filter(item => item.stage === "pdf-page-render")).toHaveLength(scan.pageCount);
    expect(timing.filter(item => item.stage === "pdf-optical-page-scan")).toHaveLength(scan.pageCount);
    expect(timing.every(item => Number.isFinite(item.milliseconds) && item.milliseconds >= 0)).toBe(true);
    expect(timing.some(item => item.stage === "pdf-page-aligned-recovery")).toBe(true);
  }, 120000);
});

describe("legacy QR recovery without redundant full-image copies", () => {
  it("preserves the exact old blank-region criteria, ignoring alpha but not faint ink", () => {
    const width = 8, height = 6, rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const region = { x: 2, y: 1, width: 4, height: 4 };
    const reference = () => {
      const pixels = [];
      for (let y = region.y; y < region.y + region.height; y++)
        for (let x = region.x; x < region.x + region.width; x++) {
          const start = (y * width + x) * 4;
          for (let c = 0; c < 4; c++) pixels.push(rgba[start + c]);
        }
      return pixels.every((value, index) => index % 4 === 3 || value === 255);
    };
    const check = () => expect(regionIsPureWhiteRgb(rgba, width, region)).toBe(reference());
    check();
    rgba[(2 * width + 3) * 4 + 3] = 0;
    check(); // Alpha alone is not printed ink.
    rgba[(2 * width + 3) * 4 + 0] = 254;
    check(); // Even one near-white printed channel cannot be skipped.
    rgba[(2 * width + 3) * 4 + 0] = 255;
    rgba[(0 * width + 0) * 4 + 2] = 0;
    check(); // Ink outside a crop must not affect the crop.
    rgba[(4 * width + 5) * 4 + 2] = 0;
    check();
  });

  it.each(["overwrite", "transfer"])("recovers every legacy QR part when the first seal callback can %s the source pixels", async operation => {
    // Only QRed seals: an unrelated code must not trigger an earlier copy
    // that would hide the regression. Disable page-aligned recovery so the
    // first callback necessarily comes from the legacy path.
    const { file, groups } = await fixture({ includeOrdinary: false });
    await withPdfDocument(file, async pdf => {
      const rendered = await renderPdfPage(pdf, 1, 2, { reference: true });
      // Node's native canvas may allocate non-transferable backing memory.
      // Use an independently allocated JS buffer to model a browser frame
      // that can actually be detached; keep the real raster for overwrite.
      const image = operation === "transfer"
        ? { ...rendered, data: new Uint8ClampedArray(rendered.data) }
        : rendered;
      const observed = [];
      const result = await scanPdfPage(image, {
        pageAligned: false,
        async onSeal(seal, frame) {
          observed.push(seal);
          if (observed.length !== 1) return;
          expect(frame).toBe(image);
          await Promise.resolve();
          if (operation === "overwrite") {
            frame.data.fill(255);
          } else {
            structuredClone(frame.data, { transfer: [frame.data.buffer] });
            expect(frame.data.byteLength).toBe(0);
          }
        },
      });
      expect(observed).toHaveLength(groups[0].seals.length);
      expect(new Set(observed)).toEqual(new Set(groups[0].seals));
      expect(new Set(result.seals)).toEqual(new Set(groups[0].seals));
      expect(result.limited).toBe(false);
    });
  }, 90000);

  it("returns original, unmodified rendered pixels after independently recovering a printed QR", async () => {
    const { file, groups } = await fixture();
    await withPdfDocument(file, async pdf => {
      const image = await renderPdfPage(pdf, 1, 2, { reference: true });
      const original = Buffer.from(image.data);
      const timing = [];
      const result = await scanPdfPage(image, { onTiming: phase => timing.push(phase) });
      expect(result.seals.some(seal => groups[0].seals.includes(seal))).toBe(true);
      expect(Buffer.from(image.data).equals(original)).toBe(true);
      expect(timing.some(phase => phase.stage === "pdf-legacy-qr-recovery")).toBe(true);
    });
  }, 90000);
});

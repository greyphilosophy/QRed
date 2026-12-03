import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it, vi } from "vitest";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, getDocument: vi.fn(actual.getDocument) };
});

it("renders alphabetic standard-font glyphs from bundled font data in Node", async () => {
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  source.addPage([240, 100]).drawText("Alphabetic glyphs", {
    x: 20, y: 40, size: 18, font,
  });
  const file = new File([await source.save()], "alphabetic-glyphs.pdf", { type: "application/pdf" });
  const image = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1));

  // Node's canvas fallback can silently omit letters while still drawing
  // numbers. It must use PDF.js's bundled font programs, not system fonts.
  expect(getDocument).toHaveBeenLastCalledWith(expect.objectContaining({
    useSystemFonts: false,
    standardFontDataUrl: expect.stringMatching(/\/standard_fonts\/$/),
  }));
  let darkPixels = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (Math.min(image.data[i], image.data[i + 1], image.data[i + 2]) < 128) darkPixels++;
  }
  // This page contains letters only. Extractable text alone would not prove
  // that the raster used by visual evidence and watermark preflight has ink.
  expect(darkPixels).toBeGreaterThan(500);
});

it.each([
  [0, 400, 200, 30, 30], [90, 200, 400, 170, 30],
  [180, 400, 200, 370, 170], [270, 200, 400, 30, 370],
])("preserves the public %i degree viewing rotation alongside original crop bounds", async (rotation, width, height, x, y) => {
  const source = await PDFDocument.create();
  const page = source.addPage([240, 160]);
  page.setCropBox(10, 20, 200, 100);
  page.setRotation(degrees(rotation));
  page.drawRectangle({ x: 20, y: 100, width: 10, height: 10, color: rgb(1, 0, 0) });
  const file = new File([await source.save()], "rotated-crop.pdf", { type: "application/pdf" });
  await withPdfDocument(file, async pdf => {
    const visible = await renderPdfPage(pdf, 1, 2, { reference: true });
    expect(visible).toMatchObject({ width, height, rotation, scale: 2,
      bounds: { x: 10, y: 20, width: 200, height: 100 } });
    const marker = (y * width + x) * 4;
    expect(Array.from(visible.data.slice(marker, marker + 4))).toEqual([255, 0, 0, 255]);

    const planning = await renderPdfPage(pdf, 1);
    expect(planning).toMatchObject({ width: 400, height: 200, rotation: 0, scale: 2,
      bounds: visible.bounds });
    const originalMarker = (30 * planning.width + 30) * 4;
    expect(Array.from(planning.data.slice(originalMarker, originalMarker + 4))).toEqual([255, 0, 0, 255]);
  });
});

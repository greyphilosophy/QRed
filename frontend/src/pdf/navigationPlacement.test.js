import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { findEntryPlacement } from "./watermark.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";

function paper(background = [255, 255, 255]) {
  const width = 300, height = 240, data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...background, 255], i);
  return { data, width, height, scale: 1, bounds: { x: 0, y: 0, width, height } };
}

function markPixel(image, x, y, color) {
  const offset = ((image.height - 1 - y) * image.width + x) * 4;
  image.data.set([...color, 255], offset);
}

function nonPaperPixels(image, box, background = [255, 255, 255]) {
  const left = Math.floor(box.x * image.scale), right = Math.ceil((box.x + box.width) * image.scale);
  const top = Math.floor((image.bounds.height - box.y - box.height) * image.scale);
  const bottom = Math.ceil((image.bounds.height - box.y) * image.scale);
  const values = [];
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const offset = (y * image.width + x) * 4, color = [...image.data.subarray(offset, offset + 3)];
    if (color.some((value, channel) => value !== background[channel])) values.push(color);
  }
  return values;
}

// Count every visible nonwhite pixel, including graphics and annotations.
// Never infer empty space from extracted text alone: a single raster pixel
// without extracted text is sufficient to exclude an opaque panel.
describe("navigation placement protects original source ink", () => {
  // An opaque backing may cover only exact white. Text-only captions may
  // preserve uniform pale paper, but even a one-level change can be a real
  // glyph or antialias edge, so background comparison has no color tolerance.
  it.each([250, 251, 252, 253, 254])("moves an opaque QR panel away from a source pixel at gray %i", gray => {
    const image = paper(), first = findEntryPlacement(image);
    markPixel(image, first.x + first.width - 1, first.y + 8, [gray, gray, gray]);
    expect(nonPaperPixels(image, first)).toEqual([[gray, gray, gray]]);
    const fallback = findEntryPlacement(image);
    expect(fallback).not.toEqual(first);
    expect(nonPaperPixels(image, fallback)).toEqual([]);
  });

  it.each([[254, 255, 255], [255, 254, 255], [255, 255, 254]])(
    "keeps a one-level colored antialias edge outside the QR panel's clearance (%i/%i/%i)", (...color) => {
      const image = paper(), first = findEntryPlacement(image);
      // The source edge sits two points beyond the panel itself, inside the
      // existing three-point safety margin around its opaque backing.
      markPixel(image, first.x + first.width + 2, first.y + 8, color);
      const fallback = findEntryPlacement(image);
      expect(fallback).not.toEqual(first);
      expect(nonPaperPixels(image, { x: fallback.x - 3, y: fallback.y - 3,
        width: fallback.width + 6, height: fallback.height + 6 })).toEqual([]);
    });

  it("declines an opaque panel when even the faint source background leaves no white candidate", () => {
    expect(() => findEntryPlacement(paper([254, 254, 254]))).toThrow(/No clear space/);
  });

  it.each([
    { background: 255, ink: 252, textOnly: false },
    { background: 244, ink: 243, textOnly: true },
  ])("avoids freshly rendered faint text with paper $background, ink $ink, textOnly=$textOnly", async options => {
    const initial = findEntryPlacement(paper([options.background, options.background, options.background]), options);
    const pdf = await PDFDocument.create(), page = pdf.addPage([300, 240]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const shade = value => rgb(value / 255, value / 255, value / 255);
    page.drawRectangle({ x: 0, y: 0, width: 300, height: 240, color: shade(options.background) });
    page.drawText("Note 73", { x: initial.x + 16, y: initial.y + 4, size: 8, font, color: shade(options.ink) });
    const image = await withPdfDocument(new Blob([await pdf.save()], { type: "application/pdf" }),
      document => renderPdfPage(document, 1));
    const background = [...image.data.subarray(0, 3)], sourceInk = nonPaperPixels(image, initial, background);
    expect(sourceInk.length).toBeGreaterThan(0);
    if (options.textOnly) {
      // Real glyph strokes one level darker than uniform paper used to fall
      // inside the paper-matching tolerance and permit a caption over them.
      expect(sourceInk.every(color => color.every((value, channel) => Math.abs(value - background[channel]) <= 1))).toBe(true);
    } else {
      expect(sourceInk.every(color => color.every(value => value >= 250))).toBe(true);
      expect(sourceInk.some(color => color.includes(254))).toBe(true);
    }
    const fallback = findEntryPlacement(image, options);
    expect(fallback).not.toEqual(initial);
    expect(nonPaperPixels(image, fallback, background)).toEqual([]);
  });
});

describe("text-only navigation on uniform pale paper", () => {
  it.each([[230, 230, 230], [240, 240, 240], [254, 254, 254], [236, 242, 248]])(
    "retains a text-only candidate on unchanged uniform paper (%i/%i/%i)", (...background) => {
      const image = paper(background);
      expect(findEntryPlacement(image, { textOnly: true })).toEqual({ x: 176, y: 54, width: 70, height: 14 });
      expect(() => findEntryPlacement(image)).toThrow(/No clear space/);
    });

  it.each([[243, 244, 244], [245, 244, 244], [245, 245, 245], [255, 255, 255]])(
    "moves a caption away from real darker or lighter source ink (%i/%i/%i)", (...color) => {
      const background = [244, 244, 244], image = paper(background);
      const first = findEntryPlacement(image, { textOnly: true });
      markPixel(image, first.x + first.width - 1, first.y + 4, color);
      const fallback = findEntryPlacement(image, { textOnly: true });
      expect(fallback).not.toEqual(first);
      expect(nonPaperPixels(image, fallback, background)).toEqual([]);
    });

  it("retains the existing refusal to print a caption on a uniformly dark background", () => {
    expect(() => findEntryPlacement(paper([229, 229, 229]), { textOnly: true })).toThrow(/No clear space/);
  });
});

import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { stampWatermarks } from "./watermark.js";
import { ENTRY_PANEL_HEIGHT, ENTRY_PANEL_WIDTH, ENTRY_URL } from "./navigationQr.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { scanQrImage } from "../qr/scanQrImage.js";

it.each([false, true])("fits the readable caption inside its checked backing (text only: %s)", async textOnly => {
  const pdf = await PDFDocument.create();
  pdf.addPage([360, 480]).drawText("Fictional caption print control", { x: 30, y: 400, size: 12 });
  const sourceBytes = await pdf.save();
  const before = await withPdfDocument(new Blob([sourceBytes]), source => renderPdfPage(source, 1));
  const entry = { x: 144, y: 168, width: ENTRY_PANEL_WIDTH, height: textOnly ? 14 : ENTRY_PANEL_HEIGHT };
  const printedPdf = await PDFDocument.load(sourceBytes);
  await stampWatermarks(printedPdf, [{ boxes: [], [textOnly ? "entryText" : "entry"]: entry }], [{ seals: [] }]);
  await withPdfDocument(new Blob([await printedPdf.save()]), async source => {
    const { items } = await (await source.getPage(1)).getTextContent();
    const caption = items.find(item => item.str === "Verify at qred.org");
    expect(caption).toBeDefined();
    expect(caption.height).toBe(8);
    // PDF extraction and the printer's AFM metrics differ slightly in their
    // kerning widths. Require the actual text to retain side clearance, and
    // independently check every rendered pixel outside the verified panel.
    expect(caption.transform[4] - entry.x).toBeGreaterThan(1);
    expect(entry.x + entry.width - caption.transform[4] - caption.width).toBeGreaterThan(1);
    expect(caption.transform[5]).toBe(entry.y + 3);
    const printed = await renderPdfPage(source, 1);
    const left = entry.x * printed.scale, top = (printed.bounds.height - entry.y - entry.height) * printed.scale;
    const width = entry.width * printed.scale, height = entry.height * printed.scale;
    let outsideChanges = 0;
    for (let y = 0; y < printed.height; y++) for (let x = 0; x < printed.width; x++) {
      if (x >= left && x < left + width && y >= top && y < top + height) continue;
      const offset = (y * printed.width + x) * 4;
      if ([0, 1, 2, 3].some(channel => printed.data[offset + channel] !== before.data[offset + channel])) outsideChanges++;
    }
    expect(outsideChanges).toBe(0);
    if (!textOnly) {
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row++) {
        const start = ((top + row) * printed.width + left) * 4;
        pixels.set(printed.data.subarray(start, start + width * 4), row * width * 4);
      }
      expect(scanQrImage(pixels, width, height,
        { tryRescaling: false, tryWatermark: false, maxAttempts: 1 })?.data).toBe(ENTRY_URL);
    }
  });
});

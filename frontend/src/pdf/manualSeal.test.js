import { degrees, PDFDocument, PDFName, PDFNumber, rgb } from "pdf-lib";
import { expect, it } from "vitest";
import { qredPayloadFromScanResult } from "../qr/qrPayload.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { unpaddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { checkManualSeal, placeManualSeal } from "./manualSeal.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { crop, readableEntry } from "./watermark.js";
import { renderManualPages } from "./renderManualPages.js";
import { ENTRY_PANEL_WIDTH, ENTRY_PANEL_HEIGHT } from "./navigationQr.js";
import { DEFAULT_WATERMARK_MARGIN_POINTS } from "../qr/watermarkLayout.js";

const content = "Sample pickup pass 03714";
const signed = (text = content) => createQRedSeals({ ...unpaddedDemoKeys, content: text,
  timestamp: "2026-12-10T01:04:12.000Z", pageContext: { pageNumber: 1, pageCount: 1 } });

async function render(pdf, reference = false) {
  const file = new Blob([await pdf.save()], { type: "application/pdf" });
  return withPdfDocument(file, doc => renderPdfPage(doc, 1, 2, { reference }));
}

const box = { x: 42, y: 68, size: 180 };
const visible = { mode: "visible", box };
const pale = { mode: "pale", box };

it.each([0, 90, 180, 270])("places the seal exactly at the dragged position on a %i° cropped page", async angle => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([430, 570]);
  page.setCropBox(13, 21, 395, 518);
  page.setRotation(degrees(angle));
  const record = await signed();
  const pdfBox = await placeManualSeal(page, record, visible, { source: () => render(pdf) });
  await checkManualSeal(await render(pdf), record, visible, { pdfBox });

  // The verifier and sealer both use the unrotated raster. Check a separate
  // displayed render so a shared rotation or origin mistake cannot pass.
  const image = await render(pdf, true);
  const code = scanQrImage(image.data, image.width, image.height);
  await expect(verifyQRedSeals([qredPayloadFromScanResult(code)], unpaddedDemoKeys.publicKey))
    .resolves.toMatchObject({ status: "VALID", content });
  const corners = Object.entries(code.location).filter(([key]) => key.endsWith("Corner")).map(([, p]) => p);
  for (const axis of ["x", "y"]) {
    const center = corners.reduce((sum, p) => sum + p[axis], 0) / corners.length / image.scale;
    expect(Math.abs(center - (box[axis] + box.size / 2))).toBeLessThan(2);
  }
}, 15000);

it("checks the entire quiet zone against the original, even for a single faint existing mark", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 500]);
  page.drawRectangle({ x: box.x + 1, y: 500 - box.y - 2, width: 1, height: 1, color: rgb(.98, .98, .98) });
  const record = await signed();
  const original = await render(pdf);
  await expect(placeManualSeal(page, record, visible, { source: async () => original })).rejects.toThrow(/overlap/);
  const image = await render(pdf);
  expect(image.data.every((value, i) => value === original.data[i])).toBe(true);
});

it("reads the exact pale seal after stamping and rejects a different valid signed record", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 530]);
  page.drawText(content, { x: 240, y: 350, size: 10 });
  const record = await signed();
  const pdfBox = await placeManualSeal(page, record, pale);
  const image = await render(pdf);
  await checkManualSeal(image, record, pale, { pdfBox });
  await expect(checkManualSeal(image, await signed("Sample pickup pass 03715"), pale, { pdfBox }))
    .rejects.toThrow(/watermark could not be read/);
  // Opaque ink would be easier to scan but would violate the user's choice.
  const darkest = crop(image, pdfBox).data.reduce((min, sample) => Math.min(min, sample), 255);
  expect(darkest).toBeGreaterThan(215);
  expect(darkest).toBeLessThan(240);
});

it("preserves foreground ink and reports an unreadable pale placement without moving it", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 500]);
  page.drawRectangle({ x: box.x, y: 500 - box.y - box.size, width: box.size, height: box.size, color: rgb(0, 0, 0) });
  const record = await signed();
  const pdfBox = await placeManualSeal(page, record, pale);
  const image = await render(pdf);
  expect(image.data[(image.width * 200 + 200) * 4]).toBe(0);
  await expect(checkManualSeal(image, record, pale, { pdfBox })).rejects.toThrow(/watermark could not be read/);
});

it("rejects invalid geometry, undersized seals, extra pieces and custom PDF units", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 500]);
  const record = await signed();
  for (const bad of [{ x: -1 }, { y: NaN }, { size: Infinity }, { y: 321 }, { x: 221 }]) {
    await expect(placeManualSeal(page, record, { mode: "pale", box: { ...box, ...bad } })).rejects.toThrow(/inside/);
  }
  await expect(placeManualSeal(page, record, { mode: "visible", box: { ...box, size: 15 } })).rejects.toThrow(/Enlarge/);
  const multiple = await createQRedSeals({ ...unpaddedDemoKeys, content: content.repeat(200), encodingStrategy: "plaintext" });
  await expect(placeManualSeal(page, multiple, visible)).rejects.toThrow(/more than one/);
  page.node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
  await expect(placeManualSeal(page, record, pale)).rejects.toThrow(/unsupported units/);
});

it("honors cancellation during source rendering and before optical checks", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 500]);
  const record = await signed();
  const controller = new AbortController();
  const signal = controller.signal;
  const source = async () => { controller.abort(); return render(pdf); };
  await expect(placeManualSeal(page, record, visible, { signal, source })).rejects.toMatchObject({ name: "AbortError" });
  await expect(checkManualSeal(await render(pdf), record, visible, { signal })).rejects.toMatchObject({ name: "AbortError" });
});

it.each([90, 180, 270])("keeps the navigation caption upright on a %i° manual page", async angle => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([430, 570]);
  page.setCropBox(13, 21, 395, 518);
  page.setRotation(degrees(angle));
  const sealedBytes = await pdf.save(), problems = new Map();
  const bytes = await renderManualPages({ file: new Blob([sealedBytes]), sealedBytes, pageSealResults: [await signed()],
    policies: [{ manual: true, choice: visible }], problems, progress: {} });
  expect([...problems]).toEqual([]);
  await withPdfDocument(new Blob([bytes]), async doc => {
    const image = await renderPdfPage(doc, 1, 2, { reference: true });
    image.bounds = { x: 0, y: 0, width: image.width / image.scale, height: image.height / image.scale };
    const entry = { x: image.bounds.width - DEFAULT_WATERMARK_MARGIN_POINTS - ENTRY_PANEL_WIDTH,
      y: DEFAULT_WATERMARK_MARGIN_POINTS, width: ENTRY_PANEL_WIDTH, height: ENTRY_PANEL_HEIGHT };
    expect(await readableEntry(image, entry, {})).toBe(true);
    // QR readers can rotate a sideways symbol. Check the actual caption baseline
    // in display coordinates to catch a sideways or inverted instruction too.
    const first = await doc.getPage(1);
    const caption = (await first.getTextContent()).items.find(item => item.str === "Verify at qred.org");
    const [a, b, , , x, y] = caption.transform;
    const viewport = first.getViewport({ scale: 1 });
    const [left, top] = viewport.convertToViewportPoint(x, y);
    const [right, end] = viewport.convertToViewportPoint(x + a, y + b);
    expect(right).toBeGreaterThan(left);
    expect(end).toBeCloseTo(top);
    expect(top).toBeCloseTo(image.bounds.height - entry.y - 3);
  });
}, 15000);

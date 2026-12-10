import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { encodeVisualReference } from "../pageEvidence.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { qrPayloadBytes } from "../sealFormat.js";
import { extractPdfPageTexts, renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { renderSealedPdf } from "../pdf/renderSealedPdf.js";
import * as watermark from "../pdf/watermark.js";
import { checkWatermarks, findEntryPlacement, planPdfWatermarks, readableEntry, stampWatermarks, WATERMARK_GRAY } from "../pdf/watermark.js";
import { MIN_WATERMARK_MODULE_SIZE } from "../pdf/watermarkPlacement.js";
import { simulatePrintPhoto } from "../pdf/watermarkPreflight.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { decodePhotoWithRecovery } from "./decodePhotoRecovery.js";
import { framedBanner } from "./testSupport/blackBannerFixture.js";

const directory = "../tests/fixtures/adaptive-watermark/";
const reference = JSON.parse(readFileSync(`${directory}expected.json`, "utf8"));
const digest = value => createHash("sha256").update(value).digest("hex");
const words = value => value.match(/\S+/gu) ?? [];
const wrongKey = "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI";

it("splits a fitting but unreadable single record into four authenticated pale watermarks", async () => {
  const source = readFileSync(directory + reference.source.file);
  expect(digest(source)).toBe(reference.source.sha256);
  const file = new File([source], reference.source.file, { type: "application/pdf" });
  const original = await verifyQRedSeals(reference.seals, reference.publicKey);
  expect(original).toMatchObject({ status: "VALID", signature_valid: true });
  expect(reference.seals).toHaveLength(1);
  expect(qrPayloadBytes(reference.seals[0])).toHaveLength(2584);
  expect(createQRedQrSymbol(reference.seals[0])).toMatchObject({
    version: 38, errorCorrectionLevel: { bit: 1 },
  });
  expect(() => createQRedQrSymbol(reference.seals[0], { errorCorrectionLevel: "M" })).toThrow();

  const raster = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1, 1.5, { reference: true }));
  const visual = original.evidence.visual;
  expect(encodeVisualReference(raster, visual.columns, visual.rows)).toEqual(visual);
  expect(original.page_hash).toBe(reference.preparation.pageEvidenceSha256);
  expect(words((await extractPdfPageTexts(file))[0])).toEqual(words(original.content));

  // Preserve the weak representation as a real negative control. The new
  // automatic policy must not pass by relaxing optical verification.
  const [weakLayout] = await planPdfWatermarks(file, [reference], [0], { omitEntry: true });
  expect(weakLayout).toMatchObject({ pageAligned: true });
  for (const gray of [.90, .87]) {
    const pdf = await PDFDocument.load(source, { updateMetadata: false });
    const layout = { ...weakLayout, gray };
    await stampWatermarks(pdf, [layout], [reference]);
    const bytes = await pdf.save({ updateFieldAppearances: false });
    expect(await checkWatermarks(bytes, [layout], [reference]), `weak watermark at gray ${gray}`).toEqual([0]);
  }

  // This is the complete production policy, including navigation placement,
  // retry limits, exact-payload checks, and fallback bookkeeping.
  const result = await renderSealedPdf({ file, pageSealResults: [reference],
    pagesWithText: [true], pageScalingStrategy: "watermark-sheets" });
  expect(result.sheetCount).toBe(0);
  expect(result.sheetPages).toEqual([]);
  expect(result.footerPages).toEqual([]);
  const [layout] = result.watermarkLayout;
  expect(layout).toMatchObject({ pageAligned: true, errorCorrectionLevel: "H" });
  expect(layout.boxes).toHaveLength(4);
  expect(layout.gray ?? WATERMARK_GRAY).toBe(.90);
  expect(layout.entry).toBeTruthy();
  expect(layout.entryText).toBeUndefined();
  const [seals] = result.pageSealStrings;
  expect(seals).toHaveLength(4);
  const transported = await verifyQRedSeals(seals, reference.publicKey);
  expect(transported).toMatchObject({ status: "VALID", signature_valid: true,
    content: original.content, page_hash: original.page_hash, timestamp: original.timestamp,
    key_id: original.key_id, record_id: original.record_id });
  seals.forEach((seal, index) => {
    const symbol = createQRedQrSymbol(seal, { errorCorrectionLevel: layout.errorCorrectionLevel });
    expect(symbol).toMatchObject({ version: 29, errorCorrectionLevel: { bit: 2 } });
    expect(Math.min(layout.boxes[index].width, layout.boxes[index].height) / symbol.modules.size)
      .toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
  });
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  const output = await PDFDocument.load(bytes);
  expect(output.getPageCount()).toBe(1);
  expect(output.getPage(0).getSize()).toEqual({ width: reference.source.widthPt, height: reference.source.heightPt });
  const [text] = await extractPdfPageTexts(result.blob);
  expect(text.match(/Verify at qred\.org/g)).toHaveLength(1);
  expect(words(text.replace("Verify at qred.org", ""))).toEqual(words(original.content));
  const rendered = await withPdfDocument(result.blob, pdf => renderPdfPage(pdf, 1, 2));

  expect(await readableEntry(rendered, layout.entry, {})).toBe(true);
  for (const softened of [false, true]) {
    // The frame helper removes PDF bounds. The photo pipeline must discover
    // the page and grids independently; expected payloads are assertions only.
    const image = framedBanner(softened ? simulatePrintPhoto(rendered) : rendered);
    const before = digest(image.data);
    const action = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey: reference.publicKey });
    const observed = action.texts ?? (action.text ? [action.text] : []);
    expect(observed.length, `softened=${softened}`).toBe(4);
    expect(new Set(observed), `softened=${softened}`).toEqual(new Set(seals));
    const groups = await verifySealCollection(observed, reference.publicKey);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ status: "VALID", signature_valid: true,
      content: original.content, page_hash: original.page_hash, record_id: original.record_id });
    expect((await verifyQRedSeals(observed, wrongKey)).status).toBe("INVALID");
    expect(digest(image.data)).toBe(before);
  }

  // The old first blank panel clips the upper-right finder of quadrant one.
  // Reproduce that placement alone, keeping every optical and signature check
  // real, so fallback coverage survives the successful new placement.
  const unsafe = await withPdfDocument(file, async pdf => findEntryPlacement(await renderPdfPage(pdf, 1)));
  const first = layout.boxes[0], size = createQRedQrSymbol(seals[0], { errorCorrectionLevel: "H" }).modules.size;
  const finderLeft = first.x + first.width * (1 - 8 / size);
  expect(unsafe.x + unsafe.width).toBeGreaterThan(finderLeft);
  expect(unsafe.y + unsafe.height).toBeGreaterThan(first.y + first.height * (1 - 8 / size));
  expect(layout.entry.x + layout.entry.width + 8).toBeLessThanOrEqual(finderLeft);
  const placement = vi.spyOn(watermark, "findEntryForWatermark").mockResolvedValueOnce(unsafe);
  let fallback;
  try {
    fallback = await renderSealedPdf({ file, pageSealResults: [reference],
      pagesWithText: [true], pageScalingStrategy: "watermark-sheets" });
    expect(placement).toHaveBeenCalledTimes(1);
  } finally { placement.mockRestore(); }
  expect(fallback.sheetCount).toBe(1);
  expect(fallback.sheetPages).toEqual([1]);
  expect(fallback.pageSealStrings).toEqual([seals]);
  expect(fallback.watermarkLayout[0]).toEqual({ ...layout, entry: undefined });
  const backupPdf = await PDFDocument.load(await fallback.blob.arrayBuffer());
  expect(backupPdf.getPageCount()).toBe(2);
  expect(backupPdf.getPage(0).getSize()).toEqual({ width: reference.source.widthPt, height: reference.source.heightPt });
  // A complete readable watermark remains on the original page. The failed
  // navigation QR moves instructions to a full authenticated document backup.
  const textByPage = await extractPdfPageTexts(fallback.blob);
  expect(textByPage).toHaveLength(2);
  expect(words(textByPage[0])).toEqual(words(original.content));
  expect(textByPage[0]).not.toContain("Verify at qred.org");
  for (const instruction of ["Open QRed.org", "Scan the seals", "Photo the pages"]) {
    expect(textByPage[1]).toContain(instruction);
  }
  const backup = await withPdfDocument(fallback.blob, async pdf =>
    scanPdfPage(await renderPdfPage(pdf, 2), { pageAligned: false }));
  expect(backup.limited).toBe(false);
  expect([...backup.seals].sort()).toEqual([...fallback.sheetSeals].sort());
  await expect(verifySealCollection(backup.seals, reference.publicKey)).resolves.toMatchObject([
    { status: "VALID", signature_valid: true, content: original.content, page_hash: original.page_hash,
      record_id: original.record_id, timestamp: original.timestamp, evidence: original.evidence,
      seal_sheet: true, page_number: 1, page_count: 1 },
  ]);
  expect(digest(readFileSync(directory + reference.source.file))).toBe(reference.source.sha256);
}, 180000);

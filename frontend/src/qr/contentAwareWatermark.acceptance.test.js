import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import process from "node:process";
import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { encodeVisualReference } from "../pageEvidence.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { concatenate, decodeTransport, qrPayloadBytes } from "../sealFormat.js";
import { repackPageSeals } from "../sealRepacking.js";
import { extractPdfPageTexts, renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { renderSealedPdf } from "../pdf/renderSealedPdf.js";
import { planPdfWatermarks, stampWatermarks, WATERMARK_GRAY } from "../pdf/watermark.js";
import { analyzeWatermarkPage, MIN_WATERMARK_MODULE_SIZE } from "../pdf/watermarkPlacement.js";
import { summarizeWatermarkObstruction } from "../pdf/watermarkObstruction.js";
import { simulatePrintPhoto } from "../pdf/watermarkPreflight.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { scanPageAlignedImage } from "./pageAlignedScan.js";
import { decodePhotoWithRecovery } from "./decodePhotoRecovery.js";
import { framedBanner } from "./testSupport/blackBannerFixture.js";

const directory = "../tests/fixtures/content-aware-watermark/";
const reference = JSON.parse(readFileSync(`${directory}expected.json`, "utf8"));
const digest = value => createHash("sha256").update(value).digest("hex");
const words = value => value.match(/\S+/gu) ?? [];
const partLengths = seals => seals.map(seal => decodeTransport(qrPayloadBytes(seal)).data.length);

it("rescues an asymmetric source PDF with a verified unequal four-part watermark", async () => {
  const source = readFileSync(directory + reference.source.file);
  const inputBefore = structuredClone(reference);
  expect(digest(source)).toBe(reference.source.sha256);
  const file = new File([source], reference.source.file, { type: "application/pdf" });
  const original = await verifyQRedSeals(reference.seals, reference.publicKey);
  expect(original).toMatchObject({ status: "VALID", signature_valid: true });
  expect(qrPayloadBytes(reference.seals[0])).toHaveLength(2623);
  expect(reference.preparation).toMatchObject({ sourceOcrMocked: false, ocrUnavailable: false });

  // The authenticated visual and wording must belong to this exact source,
  // rather than a frozen record reused against unrelated synthetic pixels.
  const sourceRaster = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1, 1.5, { reference: true }));
  expect(encodeVisualReference(sourceRaster, original.evidence.visual.columns, original.evidence.visual.rows))
    .toEqual(original.evidence.visual);
  expect(original.page_hash).toBe(reference.preparation.pageEvidenceSha256);
  expect(words((await extractPdfPageTexts(file))[0])).toEqual(words(original.content));

  const equal = await repackPageSeals(reference.seals);
  expect(partLengths(equal)).toEqual([656, 656, 656, 655]);
  const [equalLayout] = await planPdfWatermarks(file, [{ seals: equal }], [0],
    { omitEntry: true, errorCorrectionLevel: "H" });
  expect(equalLayout).toMatchObject({ pageAligned: true, errorCorrectionLevel: "H" });
  const originalImage = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1, 2));
  const obstruction = summarizeWatermarkObstruction(analyzeWatermarkPage(originalImage), equalLayout.boxes);
  expect(obstruction[0].inkCoverage).toBeGreaterThan(.35);
  expect(obstruction.slice(1).every(item => item.inkCoverage < .15)).toBe(true);

  // Preserve the failed balanced representation as a real negative control.
  // The new policy must improve the carrier, not relax the acceptance check.
  const balancedPdf = await PDFDocument.load(source, { updateMetadata: false });
  await stampWatermarks(balancedPdf, [{ ...equalLayout, gray: .90 }], [{ seals: equal }]);
  const balancedBytes = await balancedPdf.save({ updateFieldAppearances: false });
  const balancedImage = await withPdfDocument(new Blob([balancedBytes]), pdf => renderPdfPage(pdf, 1, 2));
  const baseline = [];
  for (const softened of [false, true]) {
    const sample = softened ? { ...simulatePrintPhoto(balancedImage), bounds: balancedImage.bounds, scale: balancedImage.scale } : balancedImage;
    const observed = scanPageAlignedImage(sample).map(result => result.seal);
    const parts = observed.map(seal => decodeTransport(qrPayloadBytes(seal)).chunk_number).sort((a, b) => a - b);
    baseline.push({ softened, parts });
    expect(parts).toEqual(softened ? [1, 2, 3] : [0, 1, 2, 3]);
  }

  const sealingStart = performance.now();
  const result = await renderSealedPdf({ file, pageSealResults: [reference],
    pagesWithText: [true], pageScalingStrategy: "watermark-sheets" });
  const sealingMs = Math.round(performance.now() - sealingStart);
  expect(result.sheetCount).toBe(1);
  expect(result.sheetPages).toEqual([1]);
  expect(result.footerPages).toEqual([]);
  const [layout] = result.watermarkLayout, [seals] = result.pageSealStrings;
  expect(layout).toMatchObject({ pageAligned: true, errorCorrectionLevel: "H" });
  expect(layout.boxes).toHaveLength(4);
  expect(layout.gray ?? WATERMARK_GRAY).toBe(.90);
  expect(layout.entry).toBeUndefined();
  expect(layout.entryText).toBeUndefined();
  expect(partLengths(seals)).toEqual([585, 679, 679, 680]);
  const versions = seals.map((seal, index) => {
    const symbol = createQRedQrSymbol(seal, { errorCorrectionLevel: layout.errorCorrectionLevel });
    expect(Math.min(layout.boxes[index].width, layout.boxes[index].height) / symbol.modules.size)
      .toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
    return symbol.version;
  });
  expect(versions).toEqual([27, 30, 30, 30]);
  const reconstructed = concatenate(seals.map(seal => decodeTransport(qrPayloadBytes(seal)))
    .sort((left, right) => left.chunk_number - right.chunk_number).map(chunk => chunk.data));
  expect(reconstructed).toHaveLength(2623);
  expect(reconstructed).toEqual(qrPayloadBytes(reference.seals[0]));
  expect(await verifyQRedSeals(seals, reference.publicKey)).toMatchObject({
    status: "VALID", signature_valid: true, content: original.content, record_id: original.record_id,
    page_hash: original.page_hash, timestamp: original.timestamp, evidence: original.evidence,
  });

  const output = new Uint8Array(await result.blob.arrayBuffer());
  const outputPdf = await PDFDocument.load(output);
  const outputPageCount = outputPdf.getPageCount();
  expect(outputPageCount).toBe(2);
  expect(outputPdf.getPage(0).getSize()).toEqual({ width: reference.source.widthPt, height: reference.source.heightPt });
  // Keep the adopted unequal watermark on its original page. When navigation
  // cannot survive, instructions belong on a complete signed-document sheet.
  const textByPage = await extractPdfPageTexts(result.blob);
  expect(textByPage).toHaveLength(2);
  expect(words(textByPage[0])).toEqual(words(original.content));
  expect(textByPage[0]).not.toContain("Verify at qred.org");
  for (const instruction of ["Open QRed.org", "Scan the seals", "Photo the pages"]) {
    expect(textByPage[1]).toContain(instruction);
  }
  const backup = await withPdfDocument(result.blob, async pdf =>
    scanPdfPage(await renderPdfPage(pdf, 2), { pageAligned: false }));
  expect(backup.limited).toBe(false);
  expect([...backup.seals].sort()).toEqual([...result.sheetSeals].sort());
  await expect(verifySealCollection(backup.seals, reference.publicKey)).resolves.toMatchObject([
    { status: "VALID", signature_valid: true, content: original.content, page_hash: original.page_hash,
      record_id: original.record_id, timestamp: original.timestamp, evidence: original.evidence,
      seal_sheet: true, page_number: 1, page_count: 1 },
  ]);
  if (process.env.QRED_CONTENT_OUTPUT) {
    const outputDirectory = resolve(process.env.QRED_CONTENT_OUTPUT);
    mkdirSync(outputDirectory, { recursive: true });
    writeFileSync(resolve(outputDirectory, "candidate.pdf"), output);
  }
  console.log("CONTENT_AWARE_SEALED", JSON.stringify({ sealingMs, layout, versions, partLengths: partLengths(seals) }));
  const rendered = await withPdfDocument(result.blob, pdf => renderPdfPage(pdf, 1, 2));
  const photos = [];
  for (const softened of [false, true]) {
    // Framing removes PDF bounds. The normal photo reader receives only the
    // captured pixels and public test key, never the expected source wording,
    // payload, allocation, versions, or saved sealer placement.
    const image = framedBanner(softened ? simulatePrintPhoto(rendered) : rendered);
    const before = digest(image.data), started = performance.now();
    const stages = [];
    const action = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey: reference.publicKey,
      onStage: stage => stages.push(stage) });
    const elapsedMs = Math.round(performance.now() - started);
    const observed = action.texts ?? (action.text ? [action.text] : []);
    const groups = await verifySealCollection(observed, reference.publicKey);
    console.log("CONTENT_AWARE_PHOTO", JSON.stringify({ softened, elapsedMs,
      parts: observed.map(seal => decodeTransport(qrPayloadBytes(seal)).chunk_number), status: action.status, stages }));
    expect(action.timedOut ?? false).toBe(false);
    expect(observed, `softened=${softened}`).toHaveLength(4);
    expect(observed.every(seal => seals.includes(seal)), `softened=${softened}`).toBe(true);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ status: "VALID", signature_valid: true,
      content: original.content, page_hash: original.page_hash, record_id: original.record_id });
    expect(digest(image.data)).toBe(before);
    photos.push({ softened, elapsedMs, parts: observed.map(seal => decodeTransport(qrPayloadBytes(seal)).chunk_number),
      exact: true, signatureValid: true, inputUnchanged: true });
  }
  expect(reference).toEqual(inputBefore);
  expect(digest(readFileSync(directory + reference.source.file))).toBe(reference.source.sha256);
  const report = { kind: "Freshly signed synthetic source PDF; production sealing and photo round trip",
    sourceSha256: reference.source.sha256, sourceOcrMocked: false, sourceOcrAvailable: true,
    envelopeBytes: 2623, envelopeSha256: digest(reconstructed), obstruction, baseline, partLengths: partLengths(seals), versions,
    sealingMs, sheetCount: result.sheetCount, pageCount: outputPageCount, originalPageCount: 1, photos };
  console.log("CONTENT_AWARE_ROUND_TRIP", JSON.stringify(report));
  if (process.env.QRED_CONTENT_OUTPUT) {
    const outputDirectory = resolve(process.env.QRED_CONTENT_OUTPUT);
    mkdirSync(outputDirectory, { recursive: true });
    writeFileSync(resolve(outputDirectory, "QRed_Asymmetric_Calibration_Sealed.pdf"), output);
    writeFileSync(resolve(outputDirectory, "acceptance-report.json"), JSON.stringify(report, null, 2) + "\n");
  }
}, 240000);

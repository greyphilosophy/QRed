import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import process from "node:process";
import { PDFDocument } from "pdf-lib";
import { afterAll, expect, it } from "vitest";
import { createQRedQrSymbol } from "../qredQr.js";
import { qrPayloadBytes } from "../sealFormat.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { encodeVisualReference } from "../pageEvidence.js";
import { drawQrSymbol } from "../pdf/qrDrawing.js";
import { extractPdfPageTexts, renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { renderSealedPdf } from "../pdf/renderSealedPdf.js";
import { checkWatermarks, planPdfWatermarks, stampWatermarks } from "../pdf/watermark.js";
import { MIN_WATERMARK_MODULE_SIZE } from "../pdf/watermarkPlacement.js";
import { simulatePrintPhoto } from "../pdf/watermarkPreflight.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { decodePhotoWithRecovery } from "./decodePhotoRecovery.js";
import { scanPageAlignedImage } from "./pageAlignedScan.js";
import { framedBanner } from "./testSupport/blackBannerFixture.js";

const sourcePath = "../tests/fixtures/watermark-ecc/QRed_Stronger_ECC_Test.pdf";
const reference = JSON.parse(readFileSync("../tests/fixtures/watermark-ecc/expected.json", "utf8"));
const wrongKey = "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI";
const box = { x: 54, y: 54, width: 504, height: 684 };
const digest = value => createHash("sha256").update(value).digest("hex");
const words = value => value.match(/\S+/gu) ?? [];
const levelName = { 1: "L", 0: "M", 3: "Q", 2: "H" };
const outputDirectory = process.env.QRED_ECC_OUTPUT_DIR ? resolve(process.env.QRED_ECC_OUTPUT_DIR) : null;
let report;

function exportPdf(name, bytes) {
  if (!outputDirectory) return;
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(join(outputDirectory, name), bytes);
}

function symbolDetails(symbol, gray) {
  return { version: symbol.version, modules: symbol.modules.size,
    errorCorrectionLevel: levelName[symbol.errorCorrectionLevel.bit], mask: symbol.maskPattern, gray,
    moduleWidthPt: box.width / symbol.modules.size, moduleHeightPt: box.height / symbol.modules.size };
}

afterAll(() => {
  if (!outputDirectory || !report) return;
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(join(outputDirectory, "results.json"), JSON.stringify(report, null, 2) + "\n");
});

it("automatically rescues the same signed page with a denser M watermark after the L attempts fail", async () => {
  const source = readFileSync(sourcePath), sourceHash = digest(source);
  expect(sourceHash).toBe(reference.source.sha256);
  const file = new File([source], "QRed_Stronger_ECC_Test.pdf", { type: "application/pdf" });
  const verifiedRecord = await verifyQRedSeals(reference.seals, reference.publicKey);
  expect(verifiedRecord).toMatchObject({ status: "VALID", signature_valid: true });
  expect(reference.seals).toHaveLength(1);
  const seal = reference.seals[0], payload = qrPayloadBytes(seal), metadata = decodeSeal(seal);
  expect(metadata.page_evidence).toBe(true);
  expect(verifiedRecord.page_hash).toBe(reference.preparation.pageEvidenceSha256);
  expect(verifiedRecord.evidence).toMatchObject({ width: reference.source.widthPt, height: reference.source.heightPt });
  const sourceRaster = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1, 1.5, { reference: true }));
  const signedVisual = verifiedRecord.evidence.visual;
  expect(signedVisual).toBeTruthy();
  // Rebuild the signed visual evidence from this exact source, so a record
  // that happens to have the same words but an older layout cannot pass.
  expect(encodeVisualReference(sourceRaster, signedVisual.columns, signedVisual.rows)).toEqual(signedVisual);
  const pageTexts = await extractPdfPageTexts(file);
  expect(pageTexts).toHaveLength(1);
  // The comparison changes printed QR redundancy, never the signed words.
  // PDF whitespace can differ after moving a line; every word stays in order.
  expect(words(pageTexts[0])).toEqual(words(verifiedRecord.content));
  const normalizedSource = words(pageTexts[0]).join(" ");

  const automatic = createQRedQrSymbol(seal), stronger = createQRedQrSymbol(seal, { errorCorrectionLevel: "M" });
  expect(payload).toHaveLength(2008);
  expect(automatic).toMatchObject({ version: 33, maskPattern: 6, errorCorrectionLevel: { bit: 1 } });
  expect(stronger).toMatchObject({ version: 38, maskPattern: 3, errorCorrectionLevel: { bit: 0 } });
  expect(stronger.modules.size).toBeGreaterThan(automatic.modules.size);
  expect(Math.min(box.width, box.height) / stronger.modules.size).toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);

  const [layout] = await planPdfWatermarks(file, [reference], [0], { omitEntry: true });
  expect(layout).toMatchObject({ pageAligned: true });
  expect(layout.boxes).toHaveLength(1);
  for (const [coordinate, value] of Object.entries(box)) expect(layout.boxes[0][coordinate]).toBeCloseTo(value, 10);
  report = {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    source: { file: sourcePath, sha256: sourceHash, extractedWordCount: words(pageTexts[0]).length,
      normalizedTextSha256: digest(normalizedSource), wordsMatchSignedContent: true,
      referenceRasterSha256: digest(sourceRaster.data), visualMatchesSignedEvidence: true },
    payload: { sha256: digest(payload), byteCount: payload.length, encoding: verifiedRecord.encoding,
      transportVersion: metadata.version, timestamp: verifiedRecord.timestamp, sealCount: 1,
      signatureValid: verifiedRecord.signature_valid, pageEvidenceSha256: verifiedRecord.page_hash },
    geometry: { pageWidthPt: 612, pageHeightPt: 792, box, rasterDpi: 144 },
    automatic: symbolDetails(automatic, .90), stronger: symbolDetails(stronger, .90),
    note: "Controlled regression using a fixed valid signed record freshly created from this exact source page, including its text, layout and visual evidence. A fresh UI seal can differ in identity, signature, OCR evidence, compression and resulting QR geometry. The production sealer must choose stronger ECC while preserving the signed record. Synthetic print/photo simulation is not physical printer/phone acceptance.",
    photoResults: [], completed: false,
  };

  // These are actual production planner/stamper/preflight calls. The weak
  // representation must fail below, while production selects stronger ECC.
  const baseline = await renderSealedPdf({ file, pageSealResults: [reference],
    pagesWithText: [true], pageScalingStrategy: "watermark-sheets" });
  report.baselinePolicy = { watermarkLayout: baseline.watermarkLayout, sheetCount: baseline.sheetCount,
    sheetPages: baseline.sheetPages, footerPages: baseline.footerPages };
  expect(baseline.watermarkLayout).toHaveLength(1);
  expect(baseline.watermarkLayout[0]).toMatchObject({ pageAligned: true, errorCorrectionLevel: "M" });
  expect(baseline.watermarkLayout[0].gray ?? .90).toBe(.90);
  expect(baseline.watermarkLayout[0].boxes).toEqual(layout.boxes);
  expect(baseline.watermarkLayout[0].entry).toBeUndefined();
  expect(baseline.watermarkLayout[0].entryText).toBeUndefined();
  expect(baseline.sheetCount).toBe(1);
  expect(baseline.sheetPages).toEqual([1]);
  expect(baseline.footerPages).toEqual([]);
  expect(baseline.pageSealStrings).toEqual([reference.seals]);
  const baselineBytes = new Uint8Array(await baseline.blob.arrayBuffer());
  const baselinePdf = await PDFDocument.load(baselineBytes);
  expect(baselinePdf.getPageCount()).toBe(2);
  expect(baselinePdf.getPage(0).getSize()).toEqual({ width: reference.source.widthPt, height: reference.source.heightPt });
  // The M watermark remains on the original page. A complete instructed sheet
  // supplies navigation without adding an unauthenticated text-only caption.
  const baselineText = await extractPdfPageTexts(baseline.blob);
  expect(baselineText).toHaveLength(2);
  expect(words(baselineText[0])).toEqual(words(verifiedRecord.content));
  expect(baselineText[0]).not.toContain("Verify at qred.org");
  for (const instruction of ["Open QRed.org", "Scan the seals", "Photo the pages"]) {
    expect(baselineText[1]).toContain(instruction);
  }
  const backup = await withPdfDocument(baseline.blob, async pdf =>
    scanPdfPage(await renderPdfPage(pdf, 2), { pageAligned: false }));
  expect(backup.limited).toBe(false);
  expect([...backup.seals].sort()).toEqual([...baseline.sheetSeals].sort());
  await expect(verifySealCollection(backup.seals, reference.publicKey)).resolves.toMatchObject([
    { status: "VALID", signature_valid: true, content: verifiedRecord.content, page_hash: verifiedRecord.page_hash,
      record_id: verifiedRecord.record_id, timestamp: verifiedRecord.timestamp, evidence: verifiedRecord.evidence,
      seal_sheet: true, page_number: 1, page_count: 1 },
  ]);
  exportPdf("QRed_ECC_Automatic_M_Passed.pdf", baselineBytes);

  const automaticTrials = [];
  for (const gray of [.90, .87]) {
    const pdf = await PDFDocument.load(source, { updateMetadata: false });
    const proposed = { ...layout, gray };
    await stampWatermarks(pdf, [proposed], [reference]);
    const bytes = await pdf.save({ updateFieldAppearances: false });
    const failedPages = await checkWatermarks(bytes, [proposed], [reference]);
    const rendered = await withPdfDocument(new Blob([bytes], { type: "application/pdf" }),
      document => renderPdfPage(document, 1, 2));
    const fullPage = [];
    for (const softened of [false, true]) {
      // Match production preflight's full default scan and preserve the known
      // PDF page bounds for both images. Do not use the shallow preview budget.
      const image = softened ? { ...simulatePrintPhoto(rendered), bounds: rendered.bounds, scale: rendered.scale } : rendered;
      const before = digest(image.data);
      const seals = scanPageAlignedImage(image).map(result => result.seal);
      fullPage.push({ softened, exactPayload: seals.includes(seal),
        recoveredPayloadSha256: seals.map(value => digest(qrPayloadBytes(value))), inputUnchanged: digest(image.data) === before });
      // Foreground-aware sampling now recovers the clean L raster exactly.
      // Both L shades still fail after print softening, so the complete
      // production preflight must continue to reject this representation.
      expect(seals, `Automatic L full-page scan at gray ${gray}, softened=${softened}`)
        .toEqual(softened ? [] : reference.seals);
      if (!softened) {
        await expect(verifyQRedSeals(seals, reference.publicKey)).resolves.toMatchObject({
          status: "VALID", signature_valid: true, content: verifiedRecord.content,
          page_hash: verifiedRecord.page_hash, record_id: verifiedRecord.record_id,
        });
      }
      expect(digest(image.data)).toBe(before);
    }
    automaticTrials.push({ gray, failedPages, fullPage });
    if (gray === .90) exportPdf("QRed_ECC_Auto_L_Failed.pdf", bytes);
    expect(failedPages, `Automatic L preflight at gray ${gray}`).toEqual([0]);
  }
  report.automatic.preflight = automaticTrials;

  // The explicit stronger candidate isolates representation from the
  // production policy. Signed payload and physical box stay fixed.
  const candidate = await PDFDocument.load(source, { updateMetadata: false });
  drawQrSymbol(candidate.getPage(0), stronger, layout.boxes[0], .90, true, true);
  const candidateBytes = await candidate.save({ updateFieldAppearances: false });
  const failedPages = await checkWatermarks(candidateBytes, [layout], [reference]);
  report.stronger.preflight = { failedPages };
  expect(failedPages).toEqual([]);
  exportPdf("QRed_ECC_M_Passed.pdf", candidateBytes);

  const rendered = await withPdfDocument(new Blob([candidateBytes], { type: "application/pdf" }),
    pdf => renderPdfPage(pdf, 1, 2));
  for (const softened of [false, true]) {
    const image = framedBanner(softened ? simulatePrintPhoto(rendered) : rendered);
    const before = digest(image.data), stages = [];
    const started = performance.now();
    // Only pixels enter the real still-photo dispatcher. The
    // known source text, payload and verification key are assertion oracles.
    const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey: reference.publicKey,
      onStage: stage => stages.push(stage) });
    const elapsedMs = Math.round(performance.now() - started);
    const seals = result.texts ?? (result.text ? [result.text] : []);
    const verified = await verifyQRedSeals(seals, reference.publicKey);
    const rejected = await verifyQRedSeals(seals, wrongKey);
    const measurement = { softened, status: result.status, elapsedMs, width: image.width, height: image.height,
      inputSha256: before, recoveredPayloadSha256: seals.map(value => digest(qrPayloadBytes(value))),
      exactPayload: seals.length === 1 && seals[0] === seal,
      signatureValid: verified.signature_valid === true, wrongKeyRejected: rejected.status === "INVALID",
      inputUnchanged: digest(image.data) === before, stages };
    report.photoResults.push(measurement);
    expect(seals, JSON.stringify(measurement)).toEqual(reference.seals);
    expect(verified).toMatchObject({ status: "VALID", signature_valid: true, content: verifiedRecord.content });
    expect(rejected.status).toBe("INVALID");
    expect(measurement.inputUnchanged).toBe(true);
  }
  expect(digest(source)).toBe(sourceHash);
  report.source.inputUnchanged = true;
  report.completed = true;
  console.log("WATERMARK_ECC_RESULT", JSON.stringify(report));
}, 180000);

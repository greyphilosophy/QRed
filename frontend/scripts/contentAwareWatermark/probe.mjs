import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Blob, Buffer, File } from "node:buffer";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import console from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { PDFDocument } from "pdf-lib";
import { PNG } from "pngjs";
import { repackPageSeals } from "../../src/sealRepacking.js";
import { planPdfWatermarks, stampWatermarks } from "../../src/pdf/watermark.js";
import { renderPdfPage, withPdfDocument } from "../../src/pdf/readPdfText.js";
import { simulatePrintPhoto } from "../../src/pdf/watermarkPreflight.js";
import { scanPageAlignedImage } from "../../src/qr/pageAlignedScan.js";
import { createQRedQrSymbol } from "../../src/qredQr.js";
import { decodeTransport, qrPayloadBytes } from "../../src/sealFormat.js";
import { verifyQRedSeals } from "../../src/qredVerifier.js";
import { watermarkAllocationCandidates } from "../../src/pdf/watermarkAllocation.js";
import { analyzeWatermarkPage } from "../../src/pdf/watermarkPlacement.js";
import { summarizeWatermarkObstruction } from "../../src/pdf/watermarkObstruction.js";

const sourcePath = resolve(process.env.QRED_CONTENT_SOURCE ||
  "../tests/fixtures/content-aware-watermark/QRed_Asymmetric_Calibration.pdf");
const reference = JSON.parse(readFileSync(process.env.QRED_CONTENT_EXPECTED ||
  "../tests/fixtures/content-aware-watermark/expected.json", "utf8"));
const source = readFileSync(sourcePath);
const file = new File([source], "calibration.pdf", { type: "application/pdf" });

assert.equal(createHash("sha256").update(source).digest("hex"), reference.source.sha256,
  "Regenerate the signed reference after changing the source PDF");
assert.equal((await verifyQRedSeals(reference.seals, reference.publicKey)).status, "VALID");

const equal = await repackPageSeals(reference.seals, 4);
const [layout] = await planPdfWatermarks(file, [{ seals: equal }], [0], {
  omitEntry: true,
  errorCorrectionLevel: "H",
});
const originalImage = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1, 2));
const obstruction = summarizeWatermarkObstruction(analyzeWatermarkPage(originalImage), layout.boxes);
console.log("OBSTRUCTION", JSON.stringify(obstruction));

const part = seal => decodeTransport(qrPayloadBytes(seal)).chunk_number;
const rows = [];

async function inspect(name, seals) {
  const doc = await PDFDocument.load(source, { updateMetadata: false });
  await stampWatermarks(doc, [{ ...layout, gray: .90 }], [{ seals }]);
  const bytes = await doc.save({ updateFieldAppearances: false });
  const image = await withPdfDocument(new Blob([bytes]), pdf => renderPdfPage(pdf, 1, 2));

  const conditions = [];
  for (const softened of [false, true]) {
    const sample = softened
      ? { ...simulatePrintPhoto(image), bounds: image.bounds, scale: image.scale }
      : image;
    const started = performance.now();
    const found = scanPageAlignedImage(sample).map(x => x.seal);
    conditions.push({
      softened,
      parts: found.map(part),
      exact: found.length === seals.length && found.every(x => seals.includes(x)),
      elapsedMs: Math.round(performance.now() - started),
    });
  }

  const verified = await verifyQRedSeals(seals, reference.publicKey);
  const row = {
    name,
    partLengths: seals.map(s => decodeTransport(qrPayloadBytes(s)).data.length),
    versions: seals.map(s => createQRedQrSymbol(s, { errorCorrectionLevel: "H" }).version),
    conditions,
    transportSignatureStatus: verified.status,
  };
  rows.push(row);
  console.log("CASE", JSON.stringify(row));

  if (process.env.QRED_CONTENT_OUTPUT) {
    const out = resolve(process.env.QRED_CONTENT_OUTPUT);
    mkdirSync(out, { recursive: true });
    writeFileSync(resolve(out, name + ".pdf"), bytes);
    writeFileSync(resolve(out, name + ".png"), PNG.sync.write({
      width: image.width,
      height: image.height,
      data: Buffer.from(image.data),
    }));
    writeFileSync(resolve(out, "report.json"), JSON.stringify(rows, null, 2) + "\n");
  }
  return conditions;
}

const baseline = await inspect("equal", equal);
const failedParts = [0, 1, 2, 3].filter(n => baseline.some(c => !c.parts.includes(n)));
const versionSteps = (process.env.QRED_CONTENT_STEPS || "1,2").split(",").map(Number);
const candidates = await watermarkAllocationCandidates(reference.seals, {
  boxes: layout.boxes,
  failedParts,
  obstruction,
  maxCandidates: 2,
  versionSteps,
});
for (let i = 0; i < candidates.length; i++) {
  await inspect("unequal-" + (i + 1), candidates[i].seals);
}

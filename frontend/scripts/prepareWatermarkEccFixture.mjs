// Run from frontend/ with:
// node node_modules/vite-node/vite-node.mjs scripts/prepareWatermarkEccFixture.mjs
// This signs the actual two-panel source, including freshly planned visual
// and layout evidence. The openly published test key proves no real identity.
import assert from "node:assert/strict";
import { File } from "node:buffer";
import { createHash } from "node:crypto";
import { log } from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { readPdfPagesWithEvidence } from "../src/pdf/readPdfText.js";
import { planPageEvidence } from "../src/pdf/pageEvidencePlan.js";
import { createQRedSeals } from "../src/qredSealer.js";
import { decodeSeal, verifyQRedSeals } from "../src/qredVerifier.js";
import { createQRedQrSymbol } from "../src/qredQr.js";
import { MAX_CHUNKS, qrPayloadBytes } from "../src/sealFormat.js";
import { decodePageEvidence } from "../src/pageEvidence.js";

const sourcePath = resolve(process.env.QRED_ECC_SOURCE || "../tests/fixtures/watermark-ecc/QRed_Stronger_ECC_Test.pdf");
const outputPath = resolve(process.env.QRED_ECC_EXPECTED || "../tests/fixtures/watermark-ecc/expected.json");
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const timestamp = "2026-11-21T03:57:09.095Z";
const digest = value => createHash("sha256").update(value).digest("hex");
const levelName = { 1: "L", 0: "M", 3: "Q", 2: "H" };
const source = readFileSync(sourcePath);
const file = new File([source], basename(sourcePath), { type: "application/pdf" });
const rasters = [];

// Use the production source OCR path without mocks. If that path reports its
// supported OCR-unavailable fallback, record the fact instead of claiming OCR.
const plans = await readPdfPagesWithEvidence(file, async page => {
  rasters.push({ width: page.image.width, height: page.image.height, rgbaSha256: digest(page.image.data) });
  return planPageEvidence(page, { attested: false, multiple: page.pageCount > 1,
    encodingStrategy: "automatic", maxPageSeals: MAX_CHUNKS });
});
assert.equal(plans.length, 1, "The watermark ECC regression source must be a single page");
const plan = plans[0];
assert.equal(plan.hasPdfText, true, "The fixture must take the normal watermark-eligible text-page path");
assert.ok(plan.pageEvidence, "The fresh reference must include evidence from the actual source page");

const record = await createQRedSeals({ privateKey, publicKey, timestamp,
  content: plan.text, pageEvidence: plan.pageEvidence, encodingStrategy: "automatic",
  pageContext: { pageNumber: 1, pageCount: 1 }, preferFourQrPage: true, maxPageSeals: MAX_CHUNKS });
const verified = await verifyQRedSeals(record.seals, publicKey);
assert.equal(verified.status, "VALID");
assert.equal(verified.signature_valid, true);
assert.equal(verified.content, plan.text);
assert.deepEqual(verified.evidence, decodePageEvidence(plan.pageEvidence));

const metadata = decodeSeal(record.seals[0]);
const symbols = record.seals.map(seal => {
  const qr = createQRedQrSymbol(seal), payload = qrPayloadBytes(seal);
  return { payloadBytes: payload.length, payloadSha256: digest(payload),
    version: qr.version, modules: qr.modules.size,
    errorCorrectionLevel: levelName[qr.errorCorrectionLevel.bit], mask: qr.maskPattern };
});
const output = {
  fixtureVersion: 1,
  publicKey, timestamp, seals: record.seals,
  source: { file: basename(sourcePath), sha256: digest(source), pageNumber: plan.pageNumber, pageCount: plan.pageCount,
    widthPt: plan.width, heightPt: plan.height, extractedTextSha256: digest(plan.text),
    extractedWordCount: plan.text.match(/\S+/gu)?.length ?? 0, referenceRaster: rasters[0] },
  preparation: { implementation: "readPdfPagesWithEvidence -> planPageEvidence -> createQRedSeals",
    sourceOcrMocked: false, ocrUnavailable: Boolean(plan.ocrUnavailable),
    sourceOcrReadings: plan.ocrReadings?.length ?? 0, pageEvidenceBytes: plan.pageEvidence.length,
    pageEvidenceSha256: digest(plan.pageEvidence), hasPdfText: plan.hasPdfText,
    encodingStrategy: "automatic", preferFourQrPage: true, maxPageSeals: MAX_CHUNKS },
  record: { transportVersion: metadata.version, pageEvidence: Boolean(record.page_evidence),
    encoding: record.encoding, totalSeals: record.seals.length, payloadBytes: record.payload_bytes,
    candidateEncodings: record.candidate_reports, symbols, signatureValid: verified.signature_valid },
  note: "Freshly signed from this exact synthetic PDF using the published local test key and fixed timestamp. Source OCR is attempted through production code; its availability is recorded. This fixture is not an attested account seal or a physical print/camera acceptance result.",
};
writeFileSync(outputPath, JSON.stringify(output, null, 2) + "\n");
writeFileSync(join(dirname(outputPath), "demo-public-key.txt"), publicKey + "\n");
log("WATERMARK_ECC_REFERENCE", JSON.stringify({ output: outputPath,
  sourceSha256: output.source.sha256, ocrUnavailable: output.preparation.ocrUnavailable,
  sourceOcrReadings: output.preparation.sourceOcrReadings, pageEvidenceBytes: output.preparation.pageEvidenceBytes,
  pageEvidenceSha256: output.preparation.pageEvidenceSha256,
  encoding: output.record.encoding, totalSeals: output.record.totalSeals, symbols }));

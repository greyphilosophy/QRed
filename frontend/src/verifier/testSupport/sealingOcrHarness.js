import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createSealingOcrProfiler } from "./sealingOcrProfile.js";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { findEntryPlacement, stampWatermarks } from "../../pdf/watermark.js";
import { renderPdfPage, withPdfDocument } from "../../pdf/readPdfText.js";
import { createWorker } from "tesseract.js";
import { vi } from "vitest";
import { sealPdfInBrowser } from "../../pdfClientSeal.js";
import { decodeSeal } from "../../qredVerifier.js";
import { verifySealCollection } from "../../sealCollection.js";
import { createPhotoOcrReader } from "../photoOcr.js";
import { comparePageReading } from "../photoReading.js";
import { preparePhotoReadingPixels } from "../photoReadingPixels.js";
import { createReviewItems } from "../reviewFindings.js";
import { scanPdfSeals } from "../scanPdf.js";
import { adaptCanvasOcrWorker, digest, finishOcrTrace, startOcrTrace, writeJson } from "./sealingOcrTrace.js";

const fixtureDirectory = fileURLToPath(new URL("../../../../tests/fixtures/sealing-ocr/", import.meta.url));
export const fixtureManifest = JSON.parse(readFileSync(join(fixtureDirectory, "manifest.json"), "utf8"));
export const artifactDirectory = resolve(process.env.QRED_TEST_ARTIFACT_DIR || "test-artifacts/sealing-ocr");
export const fixtureTimestamp = "2026-11-02T22:28:38.060Z";
// Published fixture identity only. This key must never sign a real document.
export const fixtureKeys = {
  privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q",
};

function imageCanvas(image) {
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  return canvas;
}

function errorArtifact(directory, error) {
  writeJson(directory, "error.json", { name: error.name, message: error.message, stack: error.stack });
}

export async function sealFixture(name, options = {}, artifactName = name) {
  const fixture = fixtureManifest.fixtures[name];
  const directory = join(artifactDirectory, artifactName);
  const bytes = readFileSync(join(fixtureDirectory, fixture.pdf));
  if (digest(bytes) !== fixture.sha256) throw new Error(`Fixture checksum changed: ${fixture.pdf}`);
  const file = new File([bytes], fixture.pdf, { type: "application/pdf" });
  const trace = startOcrTrace(directory, "source");
  const profile = createSealingOcrProfiler(directory, "sealing");
  try {
    // The timestamp affects signatures, QR modules and the pixels OCR sees.
    // Keep wall-clock Date stable, but leave performance and all timers real:
    // production retry limits must still apply on this runner.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(fixtureTimestamp));
    let result;
    try { result = await profile.time("seal-and-source-ocr", () => sealPdfInBrowser({ file, ...fixtureKeys, ...options })); }
    finally { vi.useRealTimers(); }
    const sealedBytes = new Uint8Array(await result.blob.arrayBuffer());
    writeFileSync(join(directory, "sealed.pdf"), sealedBytes);
    const references = await profile.time("authenticate-seal", () => verifySealCollection(result.pageSealStrings.flat(), fixtureKeys.publicKey));
    const metadata = { fixture: fixture.pdf, sourceSha256: fixture.sha256,
      timestamp: fixtureTimestamp, publicKey: fixtureKeys.publicKey,
      ocrUnavailablePages: result.ocrUnavailablePages, pageSealStrings: result.pageSealStrings,
      sheetSeals: result.sheetSeals || [], sheetCount: result.sheetCount || 0,
      sheetPages: result.sheetPages || [], footerPages: result.footerPages,
      watermarkLayout: result.watermarkLayout, references };
    writeJson(directory, "sealing.json", metadata);
    return { fixture, name, result, references, sealedBytes, sourceTrace: trace.workers, directory };
  } catch (error) {
    errorArtifact(directory, error);
    throw error;
  } finally {
    await finishOcrTrace(trace);
    profile.finish(trace);
  }
}

// Modify the delivered PDF, retaining its original seals and authenticated
// reference. These independently drawn edits are not resealed or fed to OCR.
export async function alteredPdf(sealed, kind) {
  const { fixture } = sealed;
  const pdf = await PDFDocument.load(sealed.sealedBytes, { updateMetadata: false });
  const page = pdf.getPage(0), height = page.getHeight();
  const white = rgb(1, 1, 1), black = rgb(0, 0, 0);
  const patch = (box, color) => {
    const [x, top, width, patchHeight] = box;
    page.drawRectangle({ x, y: height - top - patchHeight, width, height: patchHeight, color });
  };
  if (kind === "year") {
    const edit = fixture.year;
    patch(edit.box, white);
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    page.drawText(edit.observed, { x: edit.x, y: height - edit.baselineFromTop,
      size: edit.fontSize, font, color: black });
  } else if (kind === "banner") {
    const edit = fixture.banner;
    patch(edit.box, black);
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    const width = font.widthOfTextAtSize(edit.observed, edit.fontSize);
    page.drawText(edit.observed, { x: edit.box[0] + (edit.box[2] - width) / 2,
      y: height - edit.baselineFromTop, size: edit.fontSize, font, color: white });
  } else if (kind === "removedLine") {
    patch(fixture.removedLine.box, white);
  } else if (kind === "addition") {
    const edit = fixture.addition;
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText(edit.observed, { x: edit.x, y: height - edit.baselineFromTop,
      size: edit.fontSize, font, color: black });
  } else if (kind === "navigationClear" || kind === "navigationCover") {
    // Draw the real navigation panel in source-pixel-verified clear space or
    // deliberately over an authenticated year. The complete seal stays on its
    // separate sheet, isolating document comparison from seal recoverability.
    const [x, top] = fixture.year.box;
    const entry = kind === "navigationClear"
      ? await withPdfDocument(new Blob([sealed.sealedBytes], { type: "application/pdf" }), async document =>
        findEntryPlacement(await renderPdfPage(document, 1)))
      : { x: x - 5, y: height - (top - 10) - 52, width: 70, height: 52 };
    await stampWatermarks(pdf, [{ boxes: [], entry }], [{ seals: [] }]);
  } else throw new Error(`Unknown fixture edit: ${kind}`);
  return pdf.save({ updateFieldAppearances: false });
}

export async function scanAndRead(sealed, kind = "unchanged", alteredBytes) {
  const directory = join(sealed.directory, kind);
  mkdirSync(directory, { recursive: true });
  const trace = startOcrTrace(directory, "verification");
  const profile = createSealingOcrProfiler(directory, "verification");
  let reader;
  try {
    const bytes = alteredBytes ?? (kind === "unchanged" ? sealed.sealedBytes : await alteredPdf(sealed, kind));
    writeFileSync(join(directory, "input.pdf"), bytes);
    const file = new File([bytes], `${sealed.name}-${kind}.pdf`, { type: "application/pdf" });
    const observedSeals = [], frames = new Map();
    const scan = await profile.time("optical-pdf-scan", () => scanPdfSeals(file, {
      // OCR acceptance tests already retain separate full legacy QR regressions.
      // No signed seal strings, expected words or QR locations feed this scan.
      // All actual seals must still be recovered optically and authenticated.
      testSkipLegacyQr: true,
      onSeal(seal, frame) {
        observedSeals.push(seal);
        if (frame) frames.set(decodeSeal(seal).document_id, frame);
      },
      onOriginalPage(_seal, frame, { documentId }) { frames.set(documentId, frame); },
      onTiming({ stage, milliseconds }) { profile.recordStage(stage, milliseconds); },
    }));
    // Authentication and frame association use only optical scanner outputs.
    // In-memory seals returned by the sealer are assertions, never inputs here.
    const pages = await profile.time("authenticate-scanned", () => verifySealCollection(observedSeals, fixtureKeys.publicKey));
    writeJson(directory, "scan.json", { scan, observedSeals, pages,
      frames: [...frames].map(([documentId, frame]) => ({ documentId, width: frame.width, height: frame.height })) });
    if (pages.length !== 1 || pages[0].status !== "VALID" || !pages[0].signature_valid)
      throw new Error(`Optical scan did not authenticate the one fixture page: ${pages.map(page => page.status).join(", ")}`);
    const page = pages[0], frame = frames.get(page.document_id);
    if (!frame) throw new Error(`The scanner did not associate the source raster with ${page.document_id}`);
    const canvas = imageCanvas(frame);
    const originalPixels = digest(frame.data);
    writeFileSync(join(directory, "page.png"), canvas.toBuffer("image/png"));
    vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
    vi.stubGlobal("ImageData", ImageData);
    const model = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
    // Node adapters only replace canvas/worker transport. Preprocessing, the
    // recognizer, localized retries and comparison are production functions.
    reader = createPhotoOcrReader(async (_language, _mode, options) => {
      // Serializing here *before* the observer keeps the exact same pixels
      // while removing its redundant second canvas-to-PNG encoding.
      return adaptCanvasOcrWorker(await createWorker("eng", 1, { langPath: model, cacheMethod: "none", logger: options.logger }));
    }, async (source, { signal } = {}) => {
      signal?.throwIfAborted();
      const pixels = source.getContext("2d").getImageData(0, 0, source.width, source.height);
      const { image, codes, corners } = preparePhotoReadingPixels(pixels);
      signal?.throwIfAborted();
      return { canvas: imageCanvas(image), codes, corners };
    });
    const reading = await profile.time("independent-page-ocr", () => reader.read(canvas, () => {}, {
      text: page.content, evidence: page.evidence, pageNumber: page.page_number, pdfPage: true,
    }));
    const comparison = profile.timeSync("compare-signed-evidence", () => comparePageReading(page.content, reading, canvas, page.evidence, { pageNumber: page.page_number }));
    const reviews = profile.timeSync("create-review-items", () => createReviewItems(comparison));
    const preservedPixels = digest(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data) === originalPixels;
    const outcome = { scan, observedSeals, page, reading, comparison, reviews, preservedPixels,
      frame: { width: frame.width, height: frame.height }, ocrTrace: trace.workers };
    writeJson(directory, "outcome.json", outcome);
    return outcome;
  } catch (error) {
    errorArtifact(directory, error);
    throw error;
  } finally {
    reader?.dispose();
    await finishOcrTrace(trace);
    profile.finish(trace);
    vi.unstubAllGlobals();
  }
}

export function overlapsEdit(box, edit, frame, fixture) {
  const [x, y, width, height] = edit.box;
  const target = { x0: x / fixture.pageWidth * frame.width, x1: (x + width) / fixture.pageWidth * frame.width,
    y0: y / fixture.pageHeight * frame.height, y1: (y + height) / fixture.pageHeight * frame.height };
  const intersection = Math.max(0, Math.min(box.x1, target.x1) - Math.max(box.x0, target.x0))
    * Math.max(0, Math.min(box.y1, target.y1) - Math.max(box.y0, target.y0));
  const area = (box.x1 - box.x0) * (box.y1 - box.y0);
  // A page-wide or unrelated warning is not localized detection of this edit.
  return area > 0 && intersection / area >= .5;
}

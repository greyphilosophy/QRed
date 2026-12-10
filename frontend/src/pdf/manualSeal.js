import { PDFName } from "pdf-lib";
import { createQRedQrSymbol } from "../qredQr.js";
import { qredPayloadFromScanResult } from "../qr/qrPayload.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { visiblePageGeometry } from "./pageScaling.js";
import { drawQrSymbol } from "./qrDrawing.js";
import { MIN_FOOTER_MODULE_POINTS } from "./qrLayout.js";
import { sealingCheckpoint } from "./sealingProgress.js";
import { crop, WATERMARK_GRAY } from "./watermark.js";
import { MIN_WATERMARK_MODULE_SIZE } from "./watermarkPlacement.js";
import { scanAllSealsFromPage, scanFramedSealFromPage, simulatePrintPhoto } from "./watermarkPreflight.js";

// The editor measures from the displayed crop's top left. PDF drawing and
// preflight work from the unrotated page's lower left in original PDF units.
function manualPdfBox(page, { x, y, size } = {}) {
  const { width, height, rotation, bounds: { left, bottom, right, top } } = visiblePageGeometry(page);
  if ((page.node.lookup(PDFName.of("UserUnit"))?.asNumber?.() ?? 1) !== 1 || rotation % 90 !== 0) {
    throw new Error("This page uses unsupported units or rotation. Choose separate seal pages.");
  }
  if (![x, y, size].every(Number.isFinite) || x < 0 || y < 0 || size <= 0 || x + size > width || y + size > height) {
    throw new Error("Keep the entire seal inside the visible page.");
  }
  const square = { width: size, height: size };
  switch (rotation) {
    case 90: return { ...square, x: left + y, y: bottom + x };
    case 180: return { ...square, x: right - x - size, y: bottom + y };
    case 270: return { ...square, x: right - y - size, y: top - x - size };
    default: return { ...square, x: left + x, y: top - y - size };
  }
}

function blankSquare({ data, width, height, scale, bounds }, box) {
  const left = Math.floor((box.x - bounds.x) * scale);
  const right = Math.ceil((box.x + box.width - bounds.x) * scale);
  const top = Math.floor((bounds.y + bounds.height - box.y - box.height) * scale);
  const bottom = Math.ceil((bounds.y + bounds.height - box.y) * scale);
  if (left < 0 || top < 0 || right > width || bottom > height) return false;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      if (data[i] !== 255 || data[i + 1] !== 255 || data[i + 2] !== 255) return false;
    }
  }
  return true;
}

export async function placeManualSeal(page, record, choice, { source, signal } = {}) {
  signal?.throwIfAborted();
  if (choice.mode !== "visible" && choice.mode !== "pale") throw new Error("Choose a visible QR or a pale watermark.");
  if (record.seals.length !== 1) {
    throw new Error("This page needs more than one QR code. Choose automatic placement or separate seal pages.");
  }
  const pdfBox = manualPdfBox(page, choice.box);
  const pale = choice.mode === "pale";
  const symbol = createQRedQrSymbol(record.seals[0]);
  const minimum = (symbol.modules.size + 8) * (pale ? MIN_WATERMARK_MODULE_SIZE : MIN_FOOTER_MODULE_POINTS);
  if (pdfBox.width < minimum) {
    throw new Error(`This seal needs at least ${Math.ceil(minimum)} points per side including its clear border. Enlarge it or choose another layout.`);
  }
  if (!pale) {
    const image = await source();
    signal?.throwIfAborted();
    if (!blankSquare(image, pdfBox)) {
      throw new Error("The visible QR would overlap existing marks. Move it to an empty white area or choose a watermark.");
    }
  }
  drawQrSymbol(page, symbol, pdfBox, pale ? WATERMARK_GRAY : 0, pale);
  return pdfBox;
}

export async function checkManualSeal(image, record, choice, { signal, pdfBox, entry } = {}) {
  const expected = record.seals[0];
  const label = choice.mode === "pale" ? "watermark" : "visible QR";
  await sealingCheckpoint({ signal });
  const area = crop(image, pdfBox);
  for (const simulated of [false, true]) {
    await sealingCheckpoint({ signal });
    const sample = simulated ? simulatePrintPhoto(area) : area;
    const code = scanQrImage(sample.data, sample.width, sample.height, {
      tryRescaling: false, maxAttempts: 3, shouldContinue: () => !signal?.aborted,
    });
    signal?.throwIfAborted();
    if (qredPayloadFromScanResult(code) !== expected) {
      const test = simulated ? "the simulated print" : "the sealed PDF";
      throw new Error(`The ${label} could not be read in ${test}. Move or enlarge it, or choose another layout.`);
    }
  }
  await sealingCheckpoint({ signal });
  if (!scanAllSealsFromPage(image, record.seals, { entry }) &&
      !scanFramedSealFromPage(image, pdfBox, expected, { entry })) {
    throw new Error(`The ${label} could not be located in a camera view. Move or enlarge it, or choose another layout.`);
  }
}

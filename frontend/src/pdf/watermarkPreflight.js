import { photoPageSizes, scanPageAlignedImage } from "../qr/pageAlignedScan.js";
import { sealingCheckpoint } from "./sealingProgress.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { qredPayloadFromScanResult } from "../qr/qrPayload.js";

// A deliberately mild, deterministic approximation of a photographed print.
// This is a risk screen, not a guarantee for every printer or camera.
export function simulatePrintPhoto(image) {
  const { data, width, height } = image;
  const output = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    const shade = 1 - 0.06 * y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const neighbor = (y * width + Math.min(width - 1, x + 1)) * 4;
      // Soften square edges and lower ink contrast as happens after printing.
      const grain = ((x * 13 + y * 17) % 5) - 2;
      for (let channel = 0; channel < 3; channel++) {
        const softened = data[i + channel] * 0.85 + data[neighbor + channel] * 0.15;
        output[i + channel] = Math.max(0, Math.min(255,
          (255 - (255 - softened) * 0.94) * shade + grain));
      }
      output[i + 3] = 255;
    }
  }
  return { data: output, width, height };
}

function obscureDetectedCode(image, location) {
  const points = ["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"]
    .map(key => location?.[key]);
  if (points.some(point => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return false;
  const left = Math.max(0, Math.floor(Math.min(...points.map(point => point.x)) - 8));
  const top = Math.max(0, Math.floor(Math.min(...points.map(point => point.y)) - 8));
  const right = Math.min(image.width, Math.ceil(Math.max(...points.map(point => point.x)) + 8));
  const bottom = Math.min(image.height, Math.ceil(Math.max(...points.map(point => point.y)) + 8));
  if (right <= left || bottom <= top) return false;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = (y * image.width + x) * 4;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = image.data[i + 3] = 255;
  }
  return true;
}

function hideEntryCode(image, entry) {
  if (!entry) return true;
  const { bounds, scale, width, height, data } = image;
  if (!bounds || !Number.isFinite(scale) || scale <= 0) return false;
  const left = Math.max(0, Math.floor((entry.x - bounds.x) * scale) - 2);
  const right = Math.min(width, Math.ceil((entry.x + entry.width - bounds.x) * scale) + 2);
  const top = Math.max(0, Math.floor((bounds.y + bounds.height - entry.y - entry.height) * scale) - 2);
  const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height - entry.y) * scale) + 2);
  // When a camera frames the watermark, the navigation QR is usually outside
  // its field of view. Nothing needs masking in that case.
  if (right <= left || bottom <= top) return true;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = data[offset + 3] = 255;
    }
  }
  return true;
}

export function scanFramedSealFromPage(image, box, expectedSeal, { entry = null } = {}) {
  const { data, width, height, scale, bounds } = image;
  if (!bounds || !Number.isFinite(scale) || scale <= 0 ||
      !box || !Number.isFinite(box.width) || box.width <= 0) return false;
  const margin = Math.min(72, Math.max(18, box.width * 0.2));
  const x0 = Math.max(0, Math.floor((box.x - margin - bounds.x) * scale));
  const x1 = Math.min(width, Math.ceil((box.x + box.width + margin - bounds.x) * scale));
  const y0 = Math.max(0, Math.floor((bounds.y + bounds.height - box.y - box.height - margin) * scale));
  const y1 = Math.min(height, Math.ceil((bounds.y + bounds.height - box.y + margin) * scale));
  if (x1 <= x0 || y1 <= y0) return false;
  const framedWidth = x1 - x0, framedHeight = y1 - y0;
  const pixels = new Uint8ClampedArray(framedWidth * framedHeight * 4);
  for (let y = 0; y < framedHeight; y++) {
    const offset = ((y + y0) * width + x0) * 4;
    pixels.set(data.subarray(offset, offset + framedWidth * 4), y * framedWidth * 4);
  }
  const framed = {
    width: framedWidth, height: framedHeight, data: pixels, scale,
    bounds: {
      x: bounds.x + x0 / scale,
      y: bounds.y + bounds.height - y1 / scale,
      width: framedWidth / scale, height: framedHeight / scale,
    },
  };
  if (!hideEntryCode(framed, entry)) return false;
  const code = scanQrImage(framed.data, framed.width, framed.height,
    { tryRescaling: false, maxAttempts: 3 });
  return qredPayloadFromScanResult(code) === expectedSeal;
}

export function scanAllSealsFromPage(image, expectedSeals, { entry = null } = {}) {
  if (!expectedSeals.length) return true;
  const remaining = new Set(expectedSeals);
  if (remaining.size !== expectedSeals.length) return false;
  const working = { ...image, data: new Uint8ClampedArray(image.data) };
  if (!hideEntryCode(working, entry)) return false;
  for (let attempt = 0; attempt < Math.min(8, expectedSeals.length + 2); attempt++) {
    // Fast fail-closed pass: one raw decode and one local-watermark recovery.
    // The verifier can still try all of its normal camera recovery scales.
    const code = scanQrImage(working.data, working.width, working.height,
      { tryRescaling: false, maxAttempts: 3 });
    if (!code?.location) return false;
    const payload = qredPayloadFromScanResult(code);
    if (remaining.has(payload)) remaining.delete(payload);
    if (!remaining.size) return true;
    if (!obscureDetectedCode(working, code.location)) return false;
  }
  return false;
}

// Simulate a skewed shot of the entire printed sheet on a contrasting desk.
// A 10% gray watermark leaves about 7–9 levels against unevenly lit paper.
// Retain dark overprint, including any real obstruction of the QR patterns.
export function simulatePalePrint({ data, width, height, bounds, scale }, { skewed = true, framed = true } = {}) {
  const skew = framed && skewed ? Math.round(height * .02) : 0, border = framed ? 24 : 0;
  const cols = width + 2 * border + skew, rows = height + 2 * border;
  const pixels = new Uint8ClampedArray(cols * rows * 4).fill(52);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const tone = Float32Array.from({ length: 256 }, (_, v) =>
    v < 190 ? v * .87 / 190 : 1 - .002 * (255 - v));
  let seed = 1;
  for (let y = 0; y < height; y++) {
    const shift = y * skew / Math.max(1, height - 1), left = Math.floor(shift), frac = shift - left;
    const shade = 212 - 17 * (2 * y / height - 1) ** 2;
    let out = ((y + border) * cols + border + left) * 4;
    for (let x = 0; x < width; x++, out += 4) {
      const i = (y * width + x) * 4, previous = x ? i - 4 : i;
      const paper = shade - 28 * (2 * x / width - 1) ** 2;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = (seed >>> 30) - 1.5;
      for (let c = 0; c < 3; c++) {
        const value = tone[data[i + c]] * (1 - frac) + tone[data[previous + c]] * frac;
        pixels[out + c] = value * paper + grain;
      }
    }
  }
  return { data: pixels, width: cols, height: rows, ...(!framed && { bounds, scale }) };
}

function hasCameraProfile({ width, height }) {
  const quad = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
  return photoPageSizes({}, quad).some(size =>
    Math.abs(size.width - width) <= 2 && Math.abs(size.height - height) <= 2);
}

export async function checkPalePrint(image, layout, expected, progress, shouldContinue) {
  const framed = hasCameraProfile(image.bounds);
  const fullPageOnly = layout.boxes[0].width > image.bounds.width / 2;
  const bareQuadrants = !fullPageOnly && !layout.entry && !layout.entryText;
  let best = [];
  for (const skewed of framed && bareQuadrants ? [true, false] : [true]) {
    await sealingCheckpoint(progress);
    const photo = simulatePalePrint(image, { skewed, framed });
    const results = scanPageAlignedImage(photo, { shouldContinue, fullPageOnly, maxAttempts: fullPageOnly ? 3 : 12 });
    progress.signal?.throwIfAborted();
    const parts = expected.flatMap((seal, part) => results.some(result => result.seal === seal) ? [part] : []);
    if (parts.length > best.length) best = parts;
    if (best.length === expected.length) break;
  }
  return best;
}

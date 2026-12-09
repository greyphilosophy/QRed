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

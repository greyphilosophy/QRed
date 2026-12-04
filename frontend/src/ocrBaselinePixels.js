import { bytesToHex, sha256 } from "./sealFormat.js";

export const MAX_OCR_BASELINE_PIXELS = 2_000_000;

export function ocrCropArea(bbox, width, height) {
  if (!bbox) return 0;
  const { x0, x1, y0, y1 } = bbox;
  if (![x0, x1, y0, y1, width, height].every(Number.isSafeInteger) ||
      x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0 || x1 > width || y1 > height) return 0;
  return (x1 - x0) * (y1 - y0);
}

export function ocrWitnessBox(word, layoutLines, width, height) {
  if (!word || !ocrCropArea(word.bbox, width, height)) return null;
  if (word.line === null) return word.bbox;
  const line = Number.isInteger(word.line) && word.line >= 0 && layoutLines?.[word.line];
  if (!line || ![line.x, line.y, line.width, line.height].every(Number.isFinite)) return null;
  // Encode/decode the same components as a mode-3 signed line box. Rounding
  // source coordinates here ensures both sides hash the same integer pixels.
  const quantize = v => Math.round(Math.min(1, Math.max(0, v)) * 65535) / 65535;
  const [x, y, w, h] = [line.x, line.y, line.width, line.height].map(quantize);
  if (!w || !h) return null;
  return { x0: Math.min(word.bbox.x0, Math.floor(x * width)), y0: Math.min(word.bbox.y0, Math.floor(y * height)),
    x1: Math.max(word.bbox.x1, Math.min(width, Math.ceil((x + w) * width))),
    y1: Math.max(word.bbox.y1, Math.min(height, Math.ceil((y + h) * height))) };
}

// Hash the unaltered, opaque RGBA samples in this exact half-open pixel box.
// Any unsupported surface or failed read simply cannot corroborate the OCR.
export async function ocrCropHash(context, bbox) {
  const area = ocrCropArea(bbox, context?.canvas?.width, context?.canvas?.height);
  if (!area || area > MAX_OCR_BASELINE_PIXELS) return null;
  try {
    const data = context.getImageData(bbox.x0, bbox.y0, bbox.x1 - bbox.x0, bbox.y1 - bbox.y0).data;
    if (!(data instanceof Uint8ClampedArray) || data.length !== area * 4) return null;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return null;
    return bytesToHex(await sha256(data));
  } catch { return null; }
}

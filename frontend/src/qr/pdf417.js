import { BinaryBitmap, GlobalHistogramBinarizer, HybridBinarizer, PDF417Reader, RGBLuminanceSource } from "@zxing/library";
import { isCredentialText } from "./qrPayload.js";

const reader = new PDF417Reader();
const maxPixels = 1_600_000;

function read(pixels, width, height, Binarizer = HybridBinarizer) {
  const source = new RGBLuminanceSource(pixels, width, height);
  try {
    return reader.decodeMultiple(new BinaryBitmap(new Binarizer(source)))
      .map(result => result.getText()).filter(isCredentialText);
  } catch { return []; }
}

export function pdf417Credentials({ data, width, height }, shouldContinue = () => true) {
  if (!shouldContinue() || !Number.isInteger(width) || !Number.isInteger(height) ||
      width < 24 || height < 24 || data?.length !== width * height * 4) return [];
  const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)), 2400 / Math.max(width, height));
  const w = Math.floor(width * scale), h = Math.floor(height * scale);
  if (Math.min(w, h) < 24) return [];
  const gray = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const row = Math.floor((y + .5) * height / h) * width;
    for (let x = 0; x < w; x++) {
      const i = (row + Math.floor((x + .5) * width / w)) * 4;
      gray[y * w + x] = (data[i] + 2 * data[i + 1] + data[i + 2]) >>> 2;
    }
  }
  const found = read(gray, w, h);
  if (!shouldContinue()) return found;
  const rotated = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rotated[x * h + h - 1 - y] = gray[y * w + x];
  const sideways = read(rotated, h, w);
  if (!found.length && shouldContinue()) found.push(...read(gray, w, h, GlobalHistogramBinarizer));
  if (!sideways.length && shouldContinue()) sideways.push(...read(rotated, h, w, GlobalHistogramBinarizer));
  return [...new Set([...found, ...sideways])];
}

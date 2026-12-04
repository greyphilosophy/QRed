import { bytesToHex, hexToBytes, strictUtf8, utf8 } from "./sealFormat.js";
import { MAX_OCR_BASELINE_PIXELS, ocrCropArea } from "./ocrBaselinePixels.js";

// Profile 1 is the original, unfiltered PDF verification raster and first
// English OCR pass. Boxes are integer pixel edges in that exact raster.
export const OCR_BASELINE_PROFILE = 1;
export const MAX_OCR_BASELINE_WORDS = 256;
export const MAX_OCR_BASELINE_BYTES = 16 * 1024;
export const MAX_OCR_BASELINE_WORD_BYTES = 1024;
const edgeLimit = 4096, pixelLimit = 6_000_000;
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const invalid = () => { throw new Error("Invalid source OCR baseline"); };
const tooLarge = () => { throw new RangeError("Source OCR baseline exceeds its size limit"); };

function header(profile, width, height, count) {
  if (profile !== OCR_BASELINE_PROFILE || !integer(width, 1, edgeLimit) || !integer(height, 1, edgeLimit) ||
      // PDF viewport dimensions may each round up by less than a pixel.
      (width - 1) * (height - 1) > pixelLimit || !Number.isSafeInteger(count) || count < 1) invalid();
  if (count > MAX_OCR_BASELINE_WORDS) tooLarge();
}

function validate(word, width, height, lineCount, seen) {
  if (!word?.bbox || !(word.line === null || integer(word.line, 0, lineCount - 1)) ||
      !integer(word.confidence, 0, 100) || typeof word.text !== "string" || !word.text.length ||
      /[\s\p{Cc}\p{Cs}]/u.test(word.text) || word.text !== word.text.normalize("NFC") ||
      typeof word.inkHash !== "string" || !/^[0-9a-f]{64}$/.test(word.inkHash)) invalid();
  const { x0, y0, x1, y1 } = word.bbox;
  const area = ocrCropArea(word.bbox, width, height);
  if (!area) invalid();
  // One original observation per exact footprint. Distinct occurrences of
  // the same text are retained; geometry and order, never a word set, matter.
  const key = [x0, y0, x1, y1].join(":");
  if (seen.has(key)) invalid();
  seen.add(key);
  return area;
}

// The bounded, final section of page-body v2. Every unsigned integer except
// profile/confidence is a canonical 1-3 byte varint; line 0 means outside
// the signed text and line n+1 refers to signed layout row n. The 32-byte
// SHA-256 follows the exact UTF-8 word. No digest or confidence is inferred.
export function encodeOcrBaseline(baseline, lineCount) {
  if (!baseline || !Array.isArray(baseline.words) || !integer(lineCount, 1, 65535)) invalid();
  const { profile, width, height, words } = baseline;
  header(profile, width, height, words.length);
  const bytes = [profile], seen = new Set();
  let pixels = 0;
  const uint = value => {
    while (value >= 128) { bytes.push(value % 128 + 128); value = Math.floor(value / 128); }
    bytes.push(value);
  };
  uint(width); uint(height); uint(words.length);
  for (const word of words) {
    if (word?.text?.length > MAX_OCR_BASELINE_WORD_BYTES) tooLarge();
    pixels += validate(word, width, height, lineCount, seen);
    if (pixels > MAX_OCR_BASELINE_PIXELS) tooLarge();
    const text = utf8.encode(word.text);
    if (text.length > MAX_OCR_BASELINE_WORD_BYTES) tooLarge();
    const { x0, y0, x1, y1 } = word.bbox;
    uint(word.line === null ? 0 : word.line + 1);
    uint(x0); uint(y0); uint(x1 - x0); uint(y1 - y0);
    bytes.push(word.confidence); uint(text.length);
    bytes.push(...text, ...hexToBytes(word.inkHash, 32));
    if (bytes.length > MAX_OCR_BASELINE_BYTES) tooLarge();
  }
  return Uint8Array.from(bytes);
}

export function decodeOcrBaseline(bytes, lineCount) {
  if (!(bytes instanceof Uint8Array) || !integer(lineCount, 1, 65535)) invalid();
  if (bytes.length > MAX_OCR_BASELINE_BYTES) tooLarge();
  let offset = 0;
  const take = count => {
    if (offset + count > bytes.length) invalid();
    const out = bytes.subarray(offset, offset + count); offset += count; return out;
  };
  const byte = () => take(1)[0];
  const uint = () => {
    let value = 0;
    for (let i = 0; i < 3; i++) {
      const next = byte();
      value += (next & 127) * 128 ** i;
      if (next < 128) { if (i && next === 0) invalid(); return value; }
    }
    invalid();
  };
  const profile = byte(), width = uint(), height = uint(), count = uint();
  header(profile, width, height, count);
  const words = [], seen = new Set();
  let pixels = 0;
  for (let i = 0; i < count; i++) {
    const ref = uint(), x0 = uint(), y0 = uint(), x1 = x0 + uint(), y1 = y0 + uint();
    const confidence = byte(), length = uint();
    if (!integer(length, 1, MAX_OCR_BASELINE_WORD_BYTES)) invalid();
    const text = strictUtf8.decode(take(length)), inkHash = bytesToHex(take(32));
    const word = { line: ref ? ref - 1 : null, text, confidence, bbox: { x0, y0, x1, y1 }, inkHash };
    pixels += validate(word, width, height, lineCount, seen);
    if (pixels > MAX_OCR_BASELINE_PIXELS) tooLarge();
    words.push(word);
  }
  if (offset !== bytes.length) invalid();
  return { profile, width, height, words };
}

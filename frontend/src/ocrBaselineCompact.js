import { bytesToHex, hexToBytes, strictUtf8, utf8 } from "./sealFormat.js";
import { encodeOcrBaseline, MAX_OCR_BASELINE_BYTES, MAX_OCR_BASELINE_WORDS } from "./ocrBaseline.js";

// Alternative page-body-v3 encoding of exactly the same signed observations as
// v2. Repeated witness hashes are shared. Word origins use the previous word
// as an optional signed-delta reference; sizes, wording and scores are lossless.
// The planner only emits this format if the compressed body actually shrinks.
const invalid = () => { throw new Error("Invalid compact source OCR baseline"); };
const overflow = () => { throw new RangeError("Compact source OCR baseline exceeds its size limit"); };
const zigzag = n => n >= 0 ? 2 * n : -2 * n - 1;
const unzigzag = n => n % 2 ? -(n + 1) / 2 : n / 2;
const uintSize = n => n < 128 ? 1 : n < 16384 ? 2 : 3;

function putUint(bytes, value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2097151) invalid();
  do {
    const next = value % 128;
    value = Math.floor(value / 128);
    bytes.push(next | (value ? 128 : 0));
  } while (value);
}

export function encodeCompactOcrBaseline(baseline, lineCount) {
  // Reuse the v2 validation: equal logical content must obey the same count,
  // bounds, UTF-8, image-area, digest and resource limits.
  encodeOcrBaseline(baseline, lineCount);
  const { profile, width, height, words } = baseline;
  const hashes = [], hashIndex = new Map();
  for (const word of words) if (!hashIndex.has(word.inkHash)) {
    hashIndex.set(word.inkHash, hashes.length);
    hashes.push(word.inkHash);
  }
  const bytes = [profile];
  putUint(bytes, width);
  putUint(bytes, height);
  putUint(bytes, words.length);
  putUint(bytes, hashes.length);
  for (const hash of hashes) bytes.push(...hexToBytes(hash, 32));
  let previousX = 0, previousY = 0;
  for (const word of words) {
    const { x0, y0, x1, y1 } = word.bbox;
    const dx = zigzag(x0 - previousX), dy = zigzag(y0 - previousY);
    const relative = uintSize(dx) + uintSize(dy) < uintSize(x0) + uintSize(y0);
    const lineRef = word.line === null ? 0 : word.line + 1;
    putUint(bytes, lineRef * 2 + Number(relative));
    putUint(bytes, relative ? dx : x0);
    putUint(bytes, relative ? dy : y0);
    putUint(bytes, x1 - x0);
    putUint(bytes, y1 - y0);
    const text = utf8.encode(word.text);
    bytes.push(word.confidence);
    putUint(bytes, text.length);
    bytes.push(...text);
    putUint(bytes, hashIndex.get(word.inkHash));
    if (bytes.length > MAX_OCR_BASELINE_BYTES) overflow();
    previousX = x0; previousY = y0;
  }
  return Uint8Array.from(bytes);
}

export function decodeCompactOcrBaseline(bytes, lineCount) {
  if (!(bytes instanceof Uint8Array)) invalid();
  if (bytes.length > MAX_OCR_BASELINE_BYTES) overflow();
  let offset = 0;
  const take = count => {
    if (offset + count > bytes.length) invalid();
    const part = bytes.subarray(offset, offset + count);
    offset += count; return part;
  };
  const byte = () => take(1)[0];
  const uint = () => {
    let value = 0;
    for (let i = 0; i < 3; i++) {
      const next = byte();
      value += (next & 127) * 128 ** i;
      if (next < 128) {
        if (i && next === 0) invalid();
        return value;
      }
    }
    invalid();
  };
  const profile = byte(), width = uint(), height = uint(), count = uint(), hashCount = uint();
  if (!count || count > MAX_OCR_BASELINE_WORDS || !hashCount || hashCount > count) invalid();
  const hashes = [];
  for (let i = 0; i < hashCount; i++) hashes.push(bytesToHex(take(32)));
  const words = [];
  let previousX = 0, previousY = 0;
  for (let i = 0; i < count; i++) {
    const lineCode = uint(), relative = Boolean(lineCode % 2);
    const ref = Math.floor(lineCode / 2);
    const a = uint(), b = uint(), w = uint(), h = uint();
    const x0 = relative ? previousX + unzigzag(a) : a;
    const y0 = relative ? previousY + unzigzag(b) : b;
    const confidence = byte(), length = uint();
    if (!length || length > 1024) invalid();
    const text = strictUtf8.decode(take(length)), id = uint();
    if (id >= hashes.length) invalid();
    words.push({
      line: ref ? ref - 1 : null, text, confidence,
      bbox: { x0, y0, x1: x0 + w, y1: y0 + h }, inkHash: hashes[id],
    });
    previousX = x0; previousY = y0;
  }
  if (offset !== bytes.length) invalid();
  const result = { profile, width, height, words };
  // Also reject unused, reordered, or duplicate dictionary entries and
  // noncanonical location modes. Signed bytes have one unique representation.
  const canonical = encodeCompactOcrBaseline(result, lineCount);
  if (canonical.length !== bytes.length || canonical.some((value, i) => value !== bytes[i])) invalid();
  return result;
}

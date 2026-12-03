// EXPERIMENT ONLY. Nothing in the application imports this module.
// This receipt is deliberately outside the printed QRed format. It authenticates
// the finished PDF bytes, not a reconstruction of the source document's text.
import { getPublicKeyAsync, signAsync, verifyAsync } from "@noble/ed25519";
import { PDFDocument } from "pdf-lib";

const encoder = new TextEncoder();
const DOMAIN = encoder.encode("QRed experimental final PDF receipt v1\0");
const RECORD_DOMAIN = encoder.encode("QRed experimental ordered page records v1\0");
export const RECEIPT_PREFIX = "%QRED-EXPERIMENTAL-FILE-RECEIPT-1 ";
const PREFIX = encoder.encode(RECEIPT_PREFIX);
const HEADER_LENGTH = 56;
const RECEIPT_LENGTH = HEADER_LENGTH + 64;
const ENCODED_LENGTH = RECEIPT_LENGTH / 3 * 4;
export const ADDED_BYTES = PREFIX.length + ENCODED_LENGTH + 1;
export const MAX_PDF_BYTES = 128 * 1024 * 1024;
const MAX_ORIGINAL_PAGES = 1000;
const MAX_FINAL_PAGES = 2000;
const TAIL_BYTES = 2048;

function join(...chunks) {
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

function equal(a, b) { return a.length === b.length && a.every((value, index) => value === b[index]); }
function hex(bytes) { return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join(""); }
async function digest(bytes) { return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)); }

function encodeBase64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeBase64(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error("Noncanonical Base64URL");
  const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), character => character.charCodeAt(0));
  if (bytes.length !== length || encodeBase64(bytes) !== value) throw new Error("Invalid encoded length or padding bits");
  return bytes;
}

function snapshot(input, maximum = MAX_PDF_BYTES) {
  if (!(input instanceof Uint8Array) || input.length < 32 || input.length > maximum) throw new Error("Unsupported PDF size");
  // Copy synchronously before any await. Later caller mutations cannot change
  // the bytes being hashed, verified, parsed, or returned for rendering.
  return Uint8Array.from(input);
}

function trailer(bytes) {
  const start = Math.max(0, bytes.length - TAIL_BYTES);
  // Decode only the final ASCII trailer. A binary stream can precede it.
  const tail = String.fromCharCode(...bytes.subarray(start));
  const match = /\nstartxref\n([1-9][0-9]{0,15})\n%%EOF$/u.exec(tail);
  // JavaScript's $ also matches before a final line terminator. The issued
  // profile has no bytes after %%EOF, including a seemingly harmless newline.
  if (!match || match.index + match[0].length !== tail.length) throw new Error("Unsupported terminal PDF trailer");
  const offset = Number(match[1]);
  const index = start + match.index + 1;
  if (!Number.isSafeInteger(offset) || offset >= index) throw new Error("Invalid terminal cross-reference offset");
  if (!/^%PDF-(?:1\.[0-7]|2\.0)\n/u.test(String.fromCharCode(...bytes.subarray(0, 16)))) throw new Error("Unsupported PDF header");
  return { index, offset };
}

function encodeLine(receipt) { return join(PREFIX, encoder.encode(encodeBase64(receipt)), new Uint8Array([10])); }

function embed(bytes, receipt) {
  const end = trailer(bytes);
  return join(bytes.subarray(0, end.index), encodeLine(receipt), bytes.subarray(end.index));
}

function inspect(bytes) {
  const end = trailer(bytes);
  const lowerBound = Math.max(0, end.index - TAIL_BYTES);
  const candidates = [];
  let cursor = end.index - 1;
  // Inspect only the bounded contiguous terminal comment region. Never search
  // through content streams/strings or fall back to an older valid receipt.
  while (cursor > lowerBound) {
    let start = cursor - 1;
    while (start >= lowerBound && bytes[start] !== 10) start--;
    if (start < lowerBound) throw new Error("Terminal comment region exceeds profile limit");
    start++;
    const line = String.fromCharCode(...bytes.subarray(start, cursor));
    if (line.trim() && !/^[\t \f\0]*%/u.test(line)) break;
    if (line.includes("%QRED-EXPERIMENTAL-FILE-RECEIPT")) candidates.push({ line, start, end: cursor });
    cursor = start - 1;
  }
  if (!candidates.length) return null;
  if (candidates.length !== 1 || candidates[0].end !== end.index - 1) throw new Error("Receipt is displaced or duplicated");
  const { line, start: lineStart } = candidates[0];
  if (!line.startsWith(RECEIPT_PREFIX) || line.length !== RECEIPT_PREFIX.length + ENCODED_LENGTH) throw new Error("Malformed receipt line");
  const receipt = decodeBase64(line.slice(RECEIPT_PREFIX.length), RECEIPT_LENGTH);
  const base = join(bytes.subarray(0, lineStart), bytes.subarray(end.index));
  const baseTrailer = trailer(base);
  if (end.offset >= lineStart || baseTrailer.offset !== end.offset || !equal(embed(base, receipt), bytes)) throw new Error("Noncanonical receipt placement");
  return { base, receipt };
}

async function keyId(publicKey) { return (await digest(publicKey)).subarray(0, 8); }

function checkedCounts(originalPages, finalPages) {
  if (!Number.isSafeInteger(originalPages) || originalPages < 1 || originalPages > MAX_ORIGINAL_PAGES ||
      !Number.isSafeInteger(finalPages) || finalPages < originalPages || finalPages > MAX_FINAL_PAGES) throw new Error("Unsupported page counts");
}

async function recordRoot(pages, expectedKeyId) {
  // The caller supplies results from the existing independent page-signature
  // verifier, never receipt metadata or unverified PDF properties. Production
  // integration must keep that trust boundary and its upload generation.
  if (!Array.isArray(pages) || !pages.length || pages.length > MAX_ORIGINAL_PAGES) throw new Error("Missing authenticated page records");
  const first = pages[0], signatures = [], seen = new Set();
  for (const [index, page] of pages.entries()) {
    if (page.status !== "VALID" || page.signature_valid !== true || page.metadata_authenticated !== true ||
        page.version !== "3" || page.pdf !== true || page.key_id !== expectedKeyId ||
        page.page_number !== index + 1 || page.page_count !== pages.length ||
        typeof page.document_root !== "string" || !/^[0-9a-f]{64}$/u.test(page.document_root) ||
        page.document_root !== first.document_root || page.timestamp !== first.timestamp ||
        typeof page.record_id !== "string" || !page.record_id.startsWith("S-")) throw new Error("Page records are not one authenticated ordered document");
    const signature = decodeBase64(page.record_id.slice(2), 64);
    if (seen.has(page.record_id)) throw new Error("Duplicate signed page record");
    seen.add(page.record_id); signatures.push(signature);
  }
  const count = new Uint8Array(4);
  new DataView(count.buffer).setUint32(0, pages.length);
  return digest(join(RECORD_DOMAIN, count, ...signatures));
}

async function makeHeader(base, publicKey, pages, finalPages) {
  checkedCounts(pages?.length, finalPages);
  const id = await keyId(publicKey);
  const root = await recordRoot(pages, hex(id));
  const header = new Uint8Array(HEADER_LENGTH), view = new DataView(header.buffer);
  header.set(id, 0);
  view.setBigUint64(8, BigInt(base.length));
  view.setUint32(16, pages.length);
  view.setUint32(20, finalPages);
  header.set(root, 24);
  return header;
}

async function parsedPageCount(base) {
  const pdf = await PDFDocument.load(base, { updateMetadata: false, throwOnInvalidObject: true });
  return pdf.getPageCount();
}

/** Add a local-key-only experimental receipt AFTER all normal PDF rendering. */
export async function attachExactPdfReceipt(input, { privateKey, publicKey, verifiedPages, signal } = {}) {
  signal?.throwIfAborted();
  // Reserve the receipt itself so every issued file fits the verifier's bound.
  const base = snapshot(input, MAX_PDF_BYTES - ADDED_BYTES);
  trailer(base);
  if (inspect(base)) throw new Error("An experimental receipt is already present");
  const seed = decodeBase64(privateKey, 32), key = decodeBase64(publicKey, 32);
  if (!equal(await getPublicKeyAsync(seed), key)) throw new Error("Signing keys do not match");
  const finalPages = await parsedPageCount(base);
  const header = await makeHeader(base, key, verifiedPages, finalPages);
  const signature = await signAsync(join(DOMAIN, header, await digest(base)), seed);
  signal?.throwIfAborted();
  return embed(base, join(header, signature));
}

/**
 * Exact success requires an EXTERNAL trusted key plus independently verified
 * page records. The immutable Blob is the only successful renderable output.
 * Failed/absent results retain the untouched uploaded bytes for legacy checks.
 */
export async function verifyExactPdfReceipt(input, { publicKey, verifiedPages, signal } = {}) {
  signal?.throwIfAborted();
  let original;
  try { original = snapshot(input); }
  catch (error) { return { status: "invalid", reason: error.message }; }
  const fallbackFile = new Blob([original], { type: "application/pdf" });
  try {
    const decoded = inspect(original);
    if (!decoded) return { status: "absent", fallbackFile };
    if (!publicKey) return { status: "untrusted", reason: "No external trusted public key", fallbackFile };
    const key = decodeBase64(publicKey, 32);
    const { base, receipt } = decoded;
    const header = receipt.subarray(0, HEADER_LENGTH), signature = receipt.subarray(HEADER_LENGTH);
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const originalPages = view.getUint32(16), finalPages = view.getUint32(20);
    checkedCounts(originalPages, finalPages);
    if (view.getBigUint64(8) !== BigInt(base.length)) throw new Error("PDF length differs from receipt");
    if (!equal(header.subarray(0, 8), await keyId(key))) return { status: "untrusted", reason: "Receipt does not use the external trusted key", fallbackFile };
    const baseDigest = await digest(base);
    if (!await verifyAsync(signature, join(DOMAIN, header, baseDigest), key, { zip215: false })) throw new Error("Final PDF signature does not verify");
    signal?.throwIfAborted();
    if (verifiedPages?.length !== originalPages || !equal(await recordRoot(verifiedPages, hex(header.subarray(0, 8))), header.subarray(24))) throw new Error("Authenticated page records do not match receipt");
    if (await parsedPageCount(base) !== finalPages) throw new Error("Parsed PDF page count differs from receipt");
    signal?.throwIfAborted();
    return Object.freeze({ status: "matched", keyId: hex(header.subarray(0, 8)), sha256: hex(baseDigest),
      originalPages, finalPages, addedBytes: original.length - base.length,
      verifiedFile: new Blob([base], { type: "application/pdf" }) });
  } catch (error) {
    signal?.throwIfAborted();
    return { status: "invalid", reason: error.message, fallbackFile };
  }
}

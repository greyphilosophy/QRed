import {
  bytesToHex, concatenate, encodeBase64Url, hexToBytes, sha256, utf8,
} from "./byteCodec.js";
import { signatureBytes } from "./signatureProfile.js";

// A separate final-file signature leaves the existing printed QR formats
// unchanged. These byte-only helpers are shared by the browser and authority.
export const FINAL_PDF_RECEIPT_HEADER_BYTES = 57;

function profile(revision, version, lineChars) {
  const prefix = `%QRED-FINAL-PDF-${revision} `;
  const signatureLength = signatureBytes(version);
  const bytes = FINAL_PDF_RECEIPT_HEADER_BYTES + signatureLength;
  const encodedLength = Math.ceil(bytes * 4 / 3);
  const lines = Math.ceil(encodedLength / lineChars);
  return Object.freeze({ revision, prefix, signatureLength, bytes, encodedLength, lineChars, lines,
    addedBytes: encodedLength + lines * (prefix.length + 1) });
}

const ed25519 = profile(1, "3", 162);
const mlDsa65 = profile(2, "6", 204);
const mlDsa44 = profile(3, "7", 204);
const falconMrm1024 = profile(4, "8", 204);
const falconMrm512 = profile(5, "9", 204);
const p256 = profile(6, "A", 162);
const ethereum = profile(7, "B", 163);

// Page magic carries one ASCII character. The receipt mode is an unsigned byte.
export const receiptSealVersion = mode => mode === 11 ? "B" : mode === 10 ? "A" : String(mode);
export const receiptSigningMode = version => version === "B" ? 11 : version === "A" ? 10 : Number(version);

export function finalPdfReceiptProfile(mode) {
  if (mode === 3 || mode === 4) return ed25519;
  if (mode === 6) return mlDsa65;
  if (mode === 7) return mlDsa44;
  if (mode === 8) return falconMrm1024;
  if (mode === 9) return falconMrm512;
  if (mode === 10) return p256;
  if (mode === 11) return ethereum;
  throw new Error("Unsupported final PDF receipt mode");
}

export function finalPdfReceiptProfileForLine(line) {
  return [ed25519, mlDsa65, mlDsa44, falconMrm1024, falconMrm512, p256, ethereum].find(({ prefix }) => line.startsWith(prefix));
}

export const FINAL_PDF_RECEIPT_PREFIX = ed25519.prefix;
export const FINAL_PDF_RECEIPT_BYTES = ed25519.bytes;
export const FINAL_PDF_RECEIPT_ENCODED_LENGTH = ed25519.encodedLength;
export const FINAL_PDF_RECEIPT_LINE_BYTES = ed25519.addedBytes;
export const MAX_FINAL_PDF_BYTES = 128 * 1024 * 1024;
export const MAX_FINAL_PDF_BASE_BYTES = MAX_FINAL_PDF_BYTES - FINAL_PDF_RECEIPT_LINE_BYTES;
export const MAX_FINAL_PDF_ORIGINAL_PAGES = 65535;
export const MAX_FINAL_PDF_PAGES = 1_000_000;

function fixedBytes(value, length, label) {
  if (!ArrayBuffer.isView(value) || value.BYTES_PER_ELEMENT !== 1) throw new Error(`Invalid ${label}`);
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.length !== length) throw new Error(`Invalid ${label}`);
  return bytes;
}

function validateParameters({ mode, pdfLength, originalPages, finalPages }) {
  const maximum = MAX_FINAL_PDF_BYTES - finalPdfReceiptProfile(mode).addedBytes;
  if (!Number.isSafeInteger(pdfLength) || pdfLength < 32 || pdfLength > maximum) throw new Error("Unsupported final PDF byte length");
  if (!Number.isInteger(originalPages) || originalPages < 1 || originalPages > MAX_FINAL_PDF_ORIGINAL_PAGES ||
      !Number.isInteger(finalPages) || finalPages < originalPages || finalPages > MAX_FINAL_PDF_PAGES) throw new Error("Unsupported final PDF page counts");
}

export function pageRecordLength(mode) {
  return finalPdfReceiptProfile(mode).signatureLength + (mode === 11 ? 2 : 0);
}

export async function finalPdfRecordRoot(orderedSignatures, mode = 3, digest = sha256) {
  if (!Array.isArray(orderedSignatures) || !orderedSignatures.length || orderedSignatures.length > MAX_FINAL_PDF_ORIGINAL_PAGES) throw new Error("Missing ordered page signatures");
  const { revision } = finalPdfReceiptProfile(mode);
  const signatureLength = pageRecordLength(mode);
  const signatures = orderedSignatures.map(value => fixedBytes(value, signatureLength, "page signature"));
  if (new Set(signatures.map(encodeBase64Url)).size !== signatures.length) throw new Error("Duplicate signed page record");
  const count = new Uint8Array(4);
  new DataView(count.buffer).setUint32(0, signatures.length);
  const domain = utf8.encode(`QRed final PDF ordered page records v${revision}\0`);
  return digest(concatenate([domain, count, ...signatures]));
}

export function finalPdfReceiptHeader(parameters) {
  validateParameters(parameters);
  const { mode, keyId, pdfLength, originalPages, finalPages, recordRoot } = parameters;
  const header = new Uint8Array(FINAL_PDF_RECEIPT_HEADER_BYTES), view = new DataView(header.buffer);
  header[0] = mode;
  header.set(hexToBytes(keyId, 8), 1);
  view.setBigUint64(9, BigInt(pdfLength));
  view.setUint32(17, originalPages);
  view.setUint32(21, finalPages);
  header.set(fixedBytes(recordRoot, 32, "page record commitment"), 25);
  return header;
}

export function decodeFinalPdfReceiptHeader(value) {
  const header = fixedBytes(value, FINAL_PDF_RECEIPT_HEADER_BYTES, "final PDF receipt header");
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const length = view.getBigUint64(9);
  if (length > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Unsupported final PDF byte length");
  const parameters = { mode: header[0], keyId: bytesToHex(header.subarray(1, 9)), pdfLength: Number(length),
    originalPages: view.getUint32(17), finalPages: view.getUint32(21), recordRoot: header.slice(25) };
  validateParameters(parameters);
  return parameters;
}

export function finalPdfReceiptMessage(header, pdfDigest) {
  const { mode } = decodeFinalPdfReceiptHeader(header);
  const domain = utf8.encode(`QRed final PDF receipt v${finalPdfReceiptProfile(mode).revision}\0`);
  return concatenate([domain, header, fixedBytes(pdfDigest, 32, "final PDF digest")]);
}

export function encodeFinalPdfReceipt(header, signature) {
  const { mode } = decodeFinalPdfReceiptHeader(header);
  return concatenate([header, fixedBytes(signature, finalPdfReceiptProfile(mode).signatureLength, "final PDF signature")]);
}

export function decodeFinalPdfReceipt(value) {
  const bytes = fixedBytes(value, finalPdfReceiptProfile(value?.[0]).bytes, "final PDF receipt");
  const header = bytes.slice(0, FINAL_PDF_RECEIPT_HEADER_BYTES);
  return { ...decodeFinalPdfReceiptHeader(header), header, signature: bytes.slice(FINAL_PDF_RECEIPT_HEADER_BYTES) };
}

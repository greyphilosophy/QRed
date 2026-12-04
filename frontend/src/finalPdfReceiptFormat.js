import {
  bytesToHex, concatenate, encodeBase64Url, hexToBytes, sha256, utf8,
} from "./sealFormat.js";

// A separate final-file signature leaves the existing printed QR formats
// unchanged. These byte-only helpers are shared by the browser and authority.
const SIGNATURE_DOMAIN = utf8.encode("QRed final PDF receipt v1\0");
const RECORD_DOMAIN = utf8.encode("QRed final PDF ordered page records v1\0");
export const FINAL_PDF_RECEIPT_PREFIX = "%QRED-FINAL-PDF-1 ";
export const FINAL_PDF_RECEIPT_HEADER_BYTES = 57;
export const FINAL_PDF_RECEIPT_BYTES = FINAL_PDF_RECEIPT_HEADER_BYTES + 64;
export const FINAL_PDF_RECEIPT_ENCODED_LENGTH = Math.ceil(FINAL_PDF_RECEIPT_BYTES * 4 / 3);
export const FINAL_PDF_RECEIPT_LINE_BYTES = FINAL_PDF_RECEIPT_PREFIX.length + FINAL_PDF_RECEIPT_ENCODED_LENGTH + 1;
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
  if (mode !== 3 && mode !== 4) throw new Error("Unsupported final PDF receipt mode");
  if (!Number.isSafeInteger(pdfLength) || pdfLength < 32 || pdfLength > MAX_FINAL_PDF_BASE_BYTES) throw new Error("Unsupported final PDF byte length");
  if (!Number.isInteger(originalPages) || originalPages < 1 || originalPages > MAX_FINAL_PDF_ORIGINAL_PAGES ||
      !Number.isInteger(finalPages) || finalPages < originalPages || finalPages > MAX_FINAL_PDF_PAGES) throw new Error("Unsupported final PDF page counts");
}

export async function finalPdfRecordRoot(orderedSignatures) {
  if (!Array.isArray(orderedSignatures) || !orderedSignatures.length || orderedSignatures.length > MAX_FINAL_PDF_ORIGINAL_PAGES) throw new Error("Missing ordered page signatures");
  const signatures = orderedSignatures.map(value => fixedBytes(value, 64, "page signature"));
  if (new Set(signatures.map(encodeBase64Url)).size !== signatures.length) throw new Error("Duplicate signed page record");
  const count = new Uint8Array(4);
  new DataView(count.buffer).setUint32(0, signatures.length);
  return sha256(concatenate([RECORD_DOMAIN, count, ...signatures]));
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
  decodeFinalPdfReceiptHeader(header);
  return concatenate([SIGNATURE_DOMAIN, header, fixedBytes(pdfDigest, 32, "final PDF digest")]);
}

export function encodeFinalPdfReceipt(header, signature) {
  decodeFinalPdfReceiptHeader(header);
  return concatenate([header, fixedBytes(signature, 64, "final PDF signature")]);
}

export function decodeFinalPdfReceipt(value) {
  const bytes = fixedBytes(value, FINAL_PDF_RECEIPT_BYTES, "final PDF receipt");
  const header = bytes.slice(0, FINAL_PDF_RECEIPT_HEADER_BYTES);
  return { ...decodeFinalPdfReceiptHeader(header), header, signature: bytes.slice(FINAL_PDF_RECEIPT_HEADER_BYTES) };
}

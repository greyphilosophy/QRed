import { PDFDocument } from "pdf-lib";
import { decodeFixedBase64, encodeIdentity } from "../attestation.js";
import { bytesEqual, bytesToHex, concatenate, encodeBase64Url, sha256, utf8 } from "../sealFormat.js";
import { withLocalSigner, verifySignature } from "../signingKeys.js";
import { mlDsaRestriction } from "../mlDsa.js";
import { requireAccountSigning } from "../signingPolicy.js";
import { LocalCryptoUnavailable } from "../localCryptoError.js";
import { computeKeyId } from "../sealSignature.js";
import trustedAuthorities from "../trustedAuthorities.json";
import {
  decodeFinalPdfReceipt, encodeFinalPdfReceipt, finalPdfReceiptHeader, finalPdfReceiptMessage,
  finalPdfRecordRoot, finalPdfReceiptProfile, finalPdfReceiptProfileForLine, MAX_FINAL_PDF_BYTES,
} from "../finalPdfReceiptFormat.js";

const TAIL_BYTES = 2048;
const candidateStates = new WeakMap();
const ascii = bytes => String.fromCharCode(...bytes);

function byteInput(input) {
  if (!ArrayBuffer.isView(input) || input.BYTES_PER_ELEMENT !== 1) throw new TypeError("PDF inspection requires a byte array");
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

function terminalComments(bytes, trailerIndex) {
  const candidates = [];
  let lowerBound = Math.max(0, trailerIndex - TAIL_BYTES), cursor = trailerIndex - 1;
  while (cursor > lowerBound) {
    let start = cursor - 1;
    while (start >= lowerBound && bytes[start] !== 10) start--;
    if (start < lowerBound) return { candidates, limited: true };
    start++;
    const line = ascii(bytes.subarray(start, cursor));
    if (line.trim() && !/^[\t \f\0]*%/u.test(line)) break;
    if (line.trimStart().startsWith("%QRED-FINAL-PDF")) {
      const profile = finalPdfReceiptProfileForLine(line);
      if (!candidates.length && profile?.lines > 1) {
        lowerBound = Math.max(0, trailerIndex - TAIL_BYTES - profile.addedBytes);
      }
      candidates.push({ line, start, profile });
    }
    cursor = start - 1;
  }
  return { candidates, limited: false };
}

function terminalProfile(bytes) {
  const start = Math.max(0, bytes.length - TAIL_BYTES), tail = ascii(bytes.subarray(start));
  const lastTrailer = tail.lastIndexOf("\nstartxref\n");
  const comments = lastTrailer >= 0 ? terminalComments(bytes, start + lastTrailer + 1) : { candidates: [], limited: false };
  const match = /\nstartxref\n([1-9][0-9]{0,15})\n%%EOF$/u.exec(tail);
  const supported = match && match.index + match[0].length === tail.length;
  if (!supported) return { ...comments, supported: false };
  const index = start + match.index + 1, offset = Number(match[1]);
  const header = /^%PDF-(?:1\.[0-7]|2\.0)\n/u.test(ascii(bytes.subarray(0, 16)));
  return { ...comments, index, offset,
    supported: header && Number.isSafeInteger(offset) && offset > 0 && offset < index };
}

function receiptBlock(receipt) {
  const { lineChars, prefix } = finalPdfReceiptProfile(receipt[0]);
  const encoded = encodeBase64Url(receipt);
  let block = "";
  for (let i = 0; i < encoded.length; i += lineChars) block += prefix + encoded.slice(i, i + lineChars) + "\n";
  return utf8.encode(block);
}

function readReceiptBlock({ candidates, index }) {
  const { profile } = candidates[0];
  const start = candidates.at(-1).start;
  if (!profile || candidates.length !== profile.lines || start + profile.addedBytes !== index ||
      candidates.some(item => item.profile !== profile)) {
    throw new Error("The final PDF receipt is malformed, displaced or duplicated");
  }
  const encoded = candidates.map(item => item.line.slice(profile.prefix.length)).reverse().join("");
  return { receipt: decodeFixedBase64(encoded, profile.bytes), start };
}

function embed(base, receipt) {
  const terminal = terminalProfile(base);
  if (!terminal.supported || terminal.candidates.length || terminal.limited) throw new Error("The finished PDF cannot carry an exact-file receipt");
  return concatenate([base.subarray(0, terminal.index), receiptBlock(receipt), base.subarray(terminal.index)]);
}

function inspection(status, fallbackFile, state = {}, details = {}) {
  const result = Object.freeze({ status, fallbackFile, ...details });
  candidateStates.set(result, { ...state, fallbackFile, result });
  return result;
}

/** Copy before yielding. Candidate metadata is untrusted routing information. */
export function inspectFinalPdfReceipt(input, { signal } = {}) {
  signal?.throwIfAborted();
  const source = byteInput(input);
  const fallbackFile = new Blob([source], { type: "application/pdf" });
  if (source.length < 32 || source.length > MAX_FINAL_PDF_BYTES) return inspection("unsupported", fallbackFile, {}, { reason: "PDF size is outside the exact-file profile", receiptPresent: false });
  const original = Uint8Array.from(source);
  const terminal = terminalProfile(original), present = terminal.candidates.length > 0;
  if (!terminal.supported || terminal.limited) return inspection(present ? "invalid" : "unsupported", fallbackFile, {}, {
    reason: present ? "The final PDF receipt or its terminal position changed" : "This PDF does not use the exact-file profile",
    receiptPresent: present,
  });
  if (!present) return inspection("absent", fallbackFile, {}, { receiptPresent: false });
  try {
    const { receipt, start } = readReceiptBlock(terminal);
    const fields = decodeFinalPdfReceipt(receipt);
    const base = concatenate([original.subarray(0, start), original.subarray(terminal.index)]);
    if (terminal.offset >= start || fields.pdfLength !== base.length || !bytesEqual(embed(base, receipt), original)) throw new Error("The PDF length or receipt placement changed");
    const baseFile = new Blob([base], { type: "application/pdf" });
    return inspection("candidate", fallbackFile, { baseFile, receipt, fields }, {
      receiptPresent: true, mode: fields.mode, keyId: fields.keyId,
      originalPages: fields.originalPages, finalPages: fields.finalPages,
    });
  } catch (error) {
    return inspection("invalid", fallbackFile, {}, { reason: error.message, receiptPresent: true });
  }
}

function authenticatedPages(pages, mode, keyId, count) {
  if (!Array.isArray(pages) || !pages.length || pages.length !== count) throw new Error("Authenticated pages do not match this PDF receipt");
  const first = pages[0], signatures = [], recordIds = [];
  const { signatureLength } = finalPdfReceiptProfile(mode);
  const identity = mode === 4 ? encodeBase64Url(encodeIdentity(first?.identity)) : null;
  for (const [index, page] of pages.entries()) {
    if (page.status !== "VALID" || page.signature_valid !== true || page.metadata_authenticated !== true ||
        page.version !== String(mode) || page.pdf !== true || page.key_id !== keyId ||
        page.page_number !== index + 1 || page.page_count !== count || page.issuer_did !== first.issuer_did ||
        typeof page.document_root !== "string" || !/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/u.test(page.document_root) ||
        mode !== 4 && page.document_root.length !== 64 ||
        page.document_root !== first.document_root || typeof page.timestamp !== "string" || page.timestamp !== first.timestamp ||
        mode === 4 && (page.identity_authenticated !== true || encodeBase64Url(encodeIdentity(page.identity)) !== identity) ||
        typeof page.record_id !== "string" || !page.record_id.startsWith("S-")) throw new Error("The page records are not one authenticated ordered document");
    recordIds.push(page.record_id);
    signatures.push(decodeFixedBase64(page.record_id.slice(2), signatureLength));
  }
  return { signatures, recordIds, timestamp: first.timestamp, identity: first.identity ? { ...first.identity } : null };
}

function snapshotPages(pages) {
  return Array.isArray(pages) ? pages.map(page => ({ ...page,
    ...(page?.identity ? { identity: { ...page.identity } } : {}) })) : pages;
}

async function parsedPageCount(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  return pdf.getPageCount();
}

/** Only this function can turn an inspection into an exact-file verdict. */
export async function verifyFinalPdfReceipt(candidate, { publicKey, authorities = trustedAuthorities, verifiedPages, signal } = {}) {
  signal?.throwIfAborted();
  const state = candidateStates.get(candidate);
  if (!state) throw new TypeError("Inspect this PDF before verifying its final receipt");
  if (candidate.status !== "candidate") return state.result;
  const fail = (status, reason) => Object.freeze({ status, reason, receiptPresent: true, fallbackFile: state.fallbackFile });
  const { fields, baseFile } = state;
  if (mlDsaRestriction && (fields.mode === 6 || fields.mode === 7)) return fail("unsupported", mlDsaRestriction);
  const trustedKey = fields.mode === 4 ? authorities?.[fields.keyId] : publicKey;
  if (!trustedKey) return fail("untrusted", "No trusted key is available for this final PDF receipt");
  // Preserve the synchronous snapshot, but defer classifying failed page
  // authentication until the selected key itself is known to match this file.
  const suppliedPages = snapshotPages(verifiedPages);
  let keyId;
  try { keyId = await computeKeyId(trustedKey); }
  catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCryptoUnavailable) return fail("unsupported", error.message);
    return fail("untrusted", "The selected public key could not be read");
  }
  signal?.throwIfAborted();
  if (keyId !== fields.keyId) return fail("untrusted", "This PDF receipt does not use the selected trusted key");
  try {
    const pages = authenticatedPages(suppliedPages, fields.mode, fields.keyId, fields.originalPages);
    const base = new Uint8Array(await baseFile.arrayBuffer());
    const digest = await sha256(base);
    const message = finalPdfReceiptMessage(fields.header, digest);
    if (!await verifySignature(fields.signature, message, trustedKey, String(fields.mode), { zip215: false })) {
      return fail("invalid", "The final PDF signature does not verify");
    }
    signal?.throwIfAborted();
    if (!bytesEqual(await finalPdfRecordRoot(pages.signatures, fields.mode), fields.recordRoot)) {
      return fail("invalid", "The authenticated page records do not match this PDF receipt");
    }
    if (await parsedPageCount(base) !== fields.finalPages) return fail("invalid", "The PDF page count does not match its final receipt");
    signal?.throwIfAborted();
    return Object.freeze({ status: "matched", verifiedFile: baseFile,
      sha256: bytesToHex(digest), mode: fields.mode, keyId: fields.keyId, pdfLength: fields.pdfLength,
      originalPages: fields.originalPages, finalPages: fields.finalPages,
      recordIds: Object.freeze(pages.recordIds), addedBytes: state.fallbackFile.size - fields.pdfLength });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCryptoUnavailable) return fail("unsupported", error.message);
    return fail("invalid", error.message);
  }
}

/** Finalize only after all page rendering and backup-sheet decisions are done. */
export async function attachFinalPdfReceipt(input, { privateKey, publicKey, signer, verifiedPages, signFinalPdf, signal } = {}) {
  signal?.throwIfAborted();
  const source = byteInput(input);
  const suppliedPages = snapshotPages(verifiedPages), mode = Number(suppliedPages?.[0]?.version);
  if (source.length + finalPdfReceiptProfile(mode).addedBytes > MAX_FINAL_PDF_BYTES) throw new Error("The finished PDF exceeds the 128 MiB exact-file limit");
  const base = Uint8Array.from(source);
  const inspected = inspectFinalPdfReceipt(base, { signal });
  if (inspected.status !== "absent") throw new Error("The finished PDF could not be prepared for exact-file verification");
  const keyId = await computeKeyId(publicKey);
  signal?.throwIfAborted();
  const pages = authenticatedPages(suppliedPages, mode, keyId, suppliedPages?.length);
  const originalPages = pages.signatures.length;
  const finalPages = await parsedPageCount(base);
  signal?.throwIfAborted();
  const digest = await sha256(base);
  signal?.throwIfAborted();
  const header = finalPdfReceiptHeader({ mode, keyId, pdfLength: base.length, originalPages,
    finalPages, recordRoot: await finalPdfRecordRoot(pages.signatures, mode) });
  signal?.throwIfAborted();
  const message = finalPdfReceiptMessage(header, digest);
  let signature;
  if (mode === 4) {
    requireAccountSigning();
    if (typeof signFinalPdf !== "function") throw new Error("Account sealing requires final PDF attestation");
    signal?.throwIfAborted();
    const receipt = await signFinalPdf({ pdfDigest: encodeBase64Url(digest), pdfLength: base.length,
      originalPages, finalPages });
    if (receipt?.key_id !== keyId || receipt.timestamp !== pages.timestamp ||
        !bytesEqual(encodeIdentity(receipt.identity), encodeIdentity(pages.identity))) throw new Error("Final PDF attestation changed the authenticated account or signing session");
    signature = decodeFixedBase64(receipt.signature, 64);
  } else {
    const signReceipt = local => {
      if (local.version !== String(mode)) throw new Error("The signing key does not match this PDF receipt mode");
      signal?.throwIfAborted();
      return local.sign(message);
    };
    signature = signer ? await signReceipt(signer) : await withLocalSigner({ privateKey, publicKey }, signReceipt);
  }
  signal?.throwIfAborted();
  if (!await verifySignature(signature, message, publicKey, String(mode), { zip215: false })) {
    throw new Error("The final PDF attestation does not match the completed document");
  }
  signal?.throwIfAborted();
  return new Blob([embed(base, encodeFinalPdfReceipt(header, signature))], { type: "application/pdf" });
}

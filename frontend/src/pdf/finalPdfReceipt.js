import { byteInput, embed, receiptBytes, terminalProfile } from "./receiptBytes.js";
import * as verification from "#qred-verification";
import { restricted } from "../restricted/profile.js";
import { documentRootFromHashes } from "../documentRoot.js";
import { PDFDocument } from "pdf-lib";
import { decodeFixedBase64, encodeIdentity } from "../attestation.js";
import { bytesEqual, bytesToHex, encodeBase64Url, sha256 } from "../sealFormat.js";
import { withLocalSigner, verifySignature } from "../signingKeys.js";
import { recoveryBytes } from "../signatureProfile.js";
import { walletKeyId } from "../walletRecord.js";
import { mlDsaRestriction } from "../mlDsa.js";
import { requireAccountSigning } from "../signingPolicy.js";
import { LocalCryptoUnavailable } from "../localCryptoError.js";
import { computeKeyId } from "../sealSignature.js";
import trustedAuthorities from "../trustedAuthorities.json";
import {
  encodeFinalPdfReceipt, finalPdfReceiptHeader, finalPdfReceiptMessage,
  finalPdfRecordRoot, finalPdfReceiptProfile, pageRecordLength, receiptSealVersion, receiptSigningMode, MAX_FINAL_PDF_BYTES,
} from "../finalPdfReceiptFormat.js";

const candidateStates = new WeakMap();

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
    const { base, fields, receipt } = receiptBytes(original, terminal);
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
  const signatureLength = pageRecordLength(mode);
  let documentSignature;
  const identity = mode === 4 ? encodeBase64Url(encodeIdentity(first?.identity)) : null;
  for (const [index, page] of pages.entries()) {
    if (page.status !== "VALID" || page.signature_valid !== true || page.metadata_authenticated !== true ||
        page.version !== receiptSealVersion(mode) || page.pdf !== true || page.key_id !== keyId ||
        page.page_number !== index + 1 || page.page_count !== count || page.issuer_did !== first.issuer_did ||
        typeof page.document_root !== "string" || !/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/u.test(page.document_root) ||
        mode !== 4 && page.document_root.length !== 64 ||
        page.document_root !== first.document_root || typeof page.timestamp !== "string" || page.timestamp !== first.timestamp ||
        mode === 4 && (page.identity_authenticated !== true || encodeBase64Url(encodeIdentity(page.identity)) !== identity) ||
        typeof page.record_id !== "string" || !page.record_id.startsWith("S-")) throw new Error("The page records are not one authenticated ordered document");
    recordIds.push(page.record_id);
    const record = decodeFixedBase64(page.record_id.slice(2), signatureLength);
    if (mode === 11) {
      documentSignature ??= record.subarray(0, 65);
      if (page.wallet_address !== first.wallet_address || page.chain_id !== first.chain_id ||
          !bytesEqual(documentSignature, record.subarray(0, 65)) || record[65] * 256 + record[66] !== index + 1) {
        throw new Error("Wallet records must share one document signature and follow page order");
      }
    }
    signatures.push(record);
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
  if (restricted && fields.mode !== 3 && fields.mode !== 4) return fail("unsupported", "Only Ed25519 receipts are available in this session.");
  if (mlDsaRestriction && fields.mode === 11) return fail("unsupported", "Ethereum receipts are unavailable in this build.");
  if (mlDsaRestriction && fields.mode === 10) return fail("unsupported", "Local P-256 receipts are unavailable in this build.");
  if (mlDsaRestriction && recoveryBytes(receiptSealVersion(fields.mode))) return fail("unsupported", "Experimental Falcon receipts are unavailable in this build.");
  if (mlDsaRestriction && (fields.mode === 6 || fields.mode === 7)) return fail("unsupported", mlDsaRestriction);
  const trustedKey = fields.mode === 4 ? (restricted ? trustedAuthorities : authorities)?.[fields.keyId] : publicKey;
  if (fields.mode !== 11 && !trustedKey) return fail("untrusted", "No trusted key is available for this final PDF receipt");
  // Preserve the synchronous snapshot, but defer classifying failed page
  // authentication until the selected key itself is known to match this file.
  const suppliedPages = snapshotPages(verifiedPages);
  let keyId;
  try { keyId = fields.mode === 11 ? await walletKeyId(suppliedPages?.[0]?.wallet_address, verification.sha256)
    : await computeKeyId(trustedKey, verification.sha256); }
  catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCryptoUnavailable) return fail("unavailable", error.message);
    return fail("untrusted", "The selected public key could not be read");
  }
  signal?.throwIfAborted();
  if (keyId !== fields.keyId) return fail("untrusted", "This PDF receipt does not use the selected trusted key");
  try {
    const pages = authenticatedPages(suppliedPages, fields.mode, fields.keyId, fields.originalPages);
    const base = new Uint8Array(await baseFile.arrayBuffer());
    const digest = await verification.sha256(base);
    const valid = fields.mode === 11
      ? (await import("../walletSignature.js")).verifyWalletSignature(fields.signature, suppliedPages[0], { ...fields, digest })
      : await verifySignature(fields.signature, finalPdfReceiptMessage(fields.header, digest), trustedKey,
        receiptSealVersion(fields.mode), { zip215: false }, verification.verifyAsync);
    if (!valid) {
      return fail("invalid", "The final PDF signature does not verify");
    }
    signal?.throwIfAborted();
    if (!bytesEqual(await finalPdfRecordRoot(pages.signatures, fields.mode, verification.sha256), fields.recordRoot)) {
      return fail("invalid", "The authenticated page records do not match this PDF receipt");
    }
    if (fields.mode === 3 || fields.mode === 4 || fields.mode === 10 || fields.mode === 11 || recoveryBytes(receiptSealVersion(fields.mode))) {
      const hashes = suppliedPages.map(page => page.page_hash);
      const length = fields.mode === 4 && hashes.length > 1 ? 32 : 64;
      if (hashes.some(hash => typeof hash !== "string" || !/^[0-9a-f]{64}$/u.test(hash)) ||
          (await documentRootFromHashes(hashes, verification.sha256)).slice(0, length) !== suppliedPages[0].document_root) {
        return fail("invalid", "The ordered page hashes do not match the signed document root");
      }
    }
    if (await parsedPageCount(base) !== fields.finalPages) return fail("invalid", "The PDF page count does not match its final receipt");
    signal?.throwIfAborted();
    return Object.freeze({ status: "matched", verifiedFile: baseFile,
      sha256: bytesToHex(digest), mode: fields.mode, keyId: fields.keyId, pdfLength: fields.pdfLength,
      originalPages: fields.originalPages, finalPages: fields.finalPages,
      recordIds: Object.freeze(pages.recordIds), addedBytes: state.fallbackFile.size - fields.pdfLength });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCryptoUnavailable) return fail("unavailable", error.message);
    return fail("invalid", error.message);
  }
}

/** Finalize only after all page rendering and backup-sheet decisions are done. */
export async function attachFinalPdfReceipt(input, { privateKey, publicKey, signer, verifiedPages, signFinalPdf, signal } = {}) {
  signal?.throwIfAborted();
  const source = byteInput(input);
  const suppliedPages = snapshotPages(verifiedPages), mode = receiptSigningMode(suppliedPages?.[0]?.version);
  if (source.length + finalPdfReceiptProfile(mode).addedBytes > MAX_FINAL_PDF_BYTES) throw new Error("The finished PDF exceeds the 128 MiB exact-file limit");
  const base = Uint8Array.from(source);
  const inspected = inspectFinalPdfReceipt(base, { signal });
  if (inspected.status !== "absent") throw new Error("The finished PDF could not be prepared for exact-file verification");
  if (mode === 11 && (mlDsaRestriction || signer?.version !== "B")) throw new Error("Ethereum signing is unavailable.");
  const keyId = mode === 11 ? await walletKeyId(signer.wallet_address) : await computeKeyId(publicKey);
  signal?.throwIfAborted();
  const pages = authenticatedPages(suppliedPages, mode, keyId, suppliedPages?.length);
  const originalPages = pages.signatures.length;
  const finalPages = await parsedPageCount(base);
  signal?.throwIfAborted();
  const digest = await sha256(base);
  signal?.throwIfAborted();
  const fields = { mode, keyId, pdfLength: base.length, originalPages,
    finalPages, recordRoot: await finalPdfRecordRoot(pages.signatures, mode) };
  const header = finalPdfReceiptHeader(fields);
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
  } else if (mode === 11) {
    signature = await signer.signFile(suppliedPages[0], { ...fields, digest });
  } else {
    const signReceipt = local => {
      if (local.version !== receiptSealVersion(mode)) throw new Error("The signing key does not match this PDF receipt mode");
      signal?.throwIfAborted();
      return local.sign(message);
    };
    signature = signer ? await signReceipt(signer) : await withLocalSigner({ privateKey, publicKey }, signReceipt);
  }
  signal?.throwIfAborted();
  const valid = mode === 11
    ? (await import("../walletSignature.js")).verifyWalletSignature(signature, suppliedPages[0], { ...fields, digest })
    : await verifySignature(signature, message, publicKey, receiptSealVersion(mode), { zip215: false });
  if (!valid) {
    throw new Error("The final PDF attestation does not match the completed document");
  }
  signal?.throwIfAborted();
  return new Blob([embed(base, encodeFinalPdfReceipt(header, signature))], { type: "application/pdf" });
}

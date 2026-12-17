import { isExampleSeal } from "./verifier/testSigners.js";

/**
 * qredVerifier.js — verify and decode QRed seal strings
 *
 * Refactored: low-level QR sampling, framing, and text diff now live in src/qr/*
 * This file keeps only seal parsing, signature verification, and the public API facade.
 */
import { decodePageEvidence } from "./pageEvidence.js";
import { matchesDocumentPath } from "./documentRoot.js";
import { pageRecordBytes, walletKeyId, walletLeaf } from "./walletRecord.js";
import { mlDsaRestriction } from "./mlDsa.js";
import { ED25519, recoveryBytes } from "./signatureProfile.js";
import * as verification from "#qred-verification";
import * as issuance from "./localCrypto.js";
import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { recoverFalconPrefix, verifySignature } from "./signingKeys.js";
import { decompressBytes, MAX_SEAL_TEXT_BYTES } from "./sealCompression.js";
import { computeKeyId, sealSignatureMessage } from "./sealSignature.js";
import { bytesEqual, bytesToHex, concatenate, decodeEnvelope, decodeTransport, encodeBase64Url, isSealFragment, MAX_ENVELOPE_BYTES, pageDocumentId,
  qrPayloadBytes, strictUtf8 } from "./sealFormat.js";
import { qredPayloadFromScanResult } from "./qr/qrPayload.js";
import { tokenizeDocumentText, compareWordSequences, compareDocumentText } from "./qr/qrTextDiff.js";
import { attestationMessage, pageCommitment } from "./attestation.js";
import { decodeDocumentBundle } from "./documentBundle.js";
import { matchesFingerprint, sealKeyReference } from "./external/keyReference.js";
import { lookupScope, nativeVerificationKey } from "./external/nativeKey.js";
import { accountIssuer } from "./registry/accountIssuer.js";
import trustedAuthorities from "./trustedAuthorities.json";

export { tokenizeDocumentText, compareWordSequences, compareDocumentText };

/**
 * classifyOcrWords — given the verified QR text (the expected words) and the
 * OCR word objects from tesseract.js, mark each OCR word as either:
 *  - matched: present in the verified QR word sequence
 *  - extra:   not present in the verified QR word sequence
 *
 * This mirrors the overlay behavior historically implemented in verifier.html.
 */
export function classifyOcrWords(qrText, ocrWords) {
  const qrWords = (qrText || "").match(/\S+/g) || [];
  const pageWords = (ocrWords || []).map((word) => word?.text || "");

  const comparison = compareWordSequences(qrWords, pageWords);

  return {
    words: (ocrWords || []).map((word, index) => ({
      word,
      status: comparison.matchedPage.has(index) ? "matched" : "extra",
    })),
    missing: comparison.missingQrWords,
  };
}

export function qredTextFromScanResult(scanResult) {
  if (!scanResult || typeof scanResult === "string") return scanResult || "";
  return qredPayloadFromScanResult(scanResult) || scanResult.data || "";
}

export function qredDisplayTextFromScannedPayload(payload) {
  const decoded = decodeSeal(payload);
  if (decoded?.encoding === "plaintext" && !recoveryBytes(decoded.version) && !decoded.multipart) {
    try { return decoded.page_evidence ? decodePageEvidence(decoded.data).text : strictUtf8.decode(decoded.data); } catch { return payload || ""; }
  }
  return payload || "";
}

// Photo geometry is handled by the QR decoder. Only its corrected message
// bytes are accepted here; the verifier never recovers data from QR padding.
export function qredTextFromPhotoScanResult(_imageData, _width, _height, scanResult) {
  return qredDisplayTextFromScannedPayload(qredTextFromScanResult(scanResult));
}

export function qredPayloadFromPhotoScanResult(_imageData, _width, _height, scanResult) {
  return qredTextFromScanResult(scanResult);
}

// ── Seal parsing + signature verification ──
export function decodeSeal(sealString) {
  if (typeof sealString !== "string") return null;
  const fragment = sealString.includes("#") ? sealString.slice(sealString.indexOf("#") + 1) : sealString;
  if (!isSealFragment(fragment)) return null;
  try { return decodeTransport(qrPayloadBytes(sealString)); } catch { return null; }
}

export function verifyQRedSeals(seals, publicKey, authorities = trustedAuthorities, options = {}) {
  return checkRecords(verification, seals, publicKey, authorities, options);
}

export function checkCreatedPage(seals, publicKey, authorities = trustedAuthorities) {
  return checkRecords(issuance, seals, publicKey, authorities, {});
}

async function checkRecords(provider, seals, publicKey, authorities, options) {
  if (!Array.isArray(seals) || !seals.length) return { status: "ERROR", error_message: "No valid chunks found" };
  const chunks = new Map();
  let first, length = 0, sealSheet = false;
  for (const seal of seals) {
    const decoded = decodeSeal(seal);
    if (!decoded) return { status: "ERROR", error_message: "Malformed or unsupported seal. Re-seal older documents with the current format." };
    first ??= decoded;
    if (decoded.seal_sheet) sealSheet = true;
    if (decoded.version !== first.version || decoded.document_id !== first.document_id || decoded.total_chunks !== first.total_chunks || decoded.multipart !== first.multipart) {
      return { status: "INVALID", document_id: first.document_id, error_message: "Mixed seal sets or inconsistent chunk counts" };
    }
    const previous = chunks.get(decoded.chunk_number);
    if (previous && !bytesEqual(previous.bytes, decoded.bytes)) return { status: "INVALID", error_message: "Conflicting duplicate chunk" };
    if (!previous) length += decoded.data.length;
    if (length > MAX_ENVELOPE_BYTES) return { status: "ERROR", error_message: "Seal exceeds the size limit" };
    chunks.set(decoded.chunk_number, decoded);
  }
  const missing = [];
  for (let index = 0; index < first.total_chunks; index += 1) if (!chunks.has(index)) missing.push(index);
  if (missing.length) return { status: "INCOMPLETE", document_id: first.document_id,
    collected_chunks: chunks.size, total_chunks: first.total_chunks, error_message: `Missing chunks: [${missing.join(", ")}]` };
  let metadata = first;
  try {
    if (first.multipart) {
      const record = concatenate(Array.from({ length: first.total_chunks }, (_, index) => chunks.get(index).data));
      if (!bytesEqual((await provider.sha256(record)).subarray(0, first.digest.length), first.digest)) return { status: "INVALID", error_message: "Seal set digest does not match its contents" };
      if (first.document_bundle) {
        const metadataPages = await decodeDocumentBundle(record, options.maxBundlePages);
        const pages = [], budget = { remaining: MAX_SEAL_TEXT_BYTES };
        for (const metadata of metadataPages) {
          pages.push({ ...await verifyPageEnvelope(provider, metadata, pageDocumentId(metadata), true, publicKey, authorities, options, budget), bundle_id: first.document_id });
        }
        const failure = pages.find(page => page.status === "ERROR");
        if (failure) return { document_bundle: true, document_id: first.document_id, status: "ERROR", error_message: failure.error_message, pages };
        const status = pages.every(page => page.status === "VALID") ? "VALID"
          : pages.some(page => page.status === "INVALID") ? "INVALID" : "UNVERIFIED";
        return { document_bundle: true, document_id: first.document_id, status, pages };
      }
      metadata = decodeEnvelope(record);
      if (metadata.version !== first.version) throw new Error("Seal version does not match its chunks");
    }
  } catch (error) {
    return { status: "ERROR", document_id: first.document_id, error_message: error instanceof LocalCryptoUnavailable
      ? error.message : `Seal decoding failed: ${error.message}` };
  }
  return verifyPageEnvelope(provider, metadata, first.document_id, sealSheet, publicKey, authorities, options);
}

async function verifyPageEnvelope(provider, metadata, documentId, sealSheet, publicKey, authorities, { demoKeyOnly, defaultKey = demoKeyOnly, externalKey, rememberedKeyFor }, budget) {
  if (issuance.localEvaluation && !issuance.localEvaluation.includes(metadata.version)) {
    return { status: "ERROR", document_id: documentId, error_message: "This signature type is unavailable in this session." };
  }
  const result = {
    ...(sealSheet && metadata.pdf ? { seal_sheet: true } : {}),
    document_id: documentId, record_id: `S-${encodeBase64Url(pageRecordBytes(metadata))}`, timestamp: metadata.timestamp, encoding: metadata.encoding,
    key_id: metadata.key_id, version: metadata.version, algorithm: metadata.algorithm, pdf: metadata.pdf,
    page_number: metadata.page_number, page_count: metadata.page_count, document_root: metadata.document_root,
    metadata_authenticated: false, signature_valid: false,
    ...(metadata.issuer_did ? { issuer_did: metadata.issuer_did } : {}),
    ...(metadata.version === "4" ? { identity: metadata.identity, attestation: metadata.identity.provider, identity_authenticated: false } : {}),
  };
  const recovery = recoveryBytes(metadata.version);
  let body;
  async function readBody(data) {
    const limit = budget?.remaining ?? MAX_SEAL_TEXT_BYTES;
    body = metadata.encoding === "plaintext" ? data : await decompressBytes([data], metadata.encoding, limit);
    if (body.length > limit) throw new Error("Seal text exceeds the 8 MiB limit");
    if (budget) budget.remaining -= body.length;
    const evidence = metadata.page_evidence ? decodePageEvidence(body) : null;
    if (evidence) result.evidence = evidence;
    result.content = evidence ? evidence.text : strictUtf8.decode(body);
    result.page_hash = metadata.version === "B"
      ? await walletLeaf(body, metadata.page_number, metadata.page_evidence, provider.sha256)
      : metadata.pdf ? bytesToHex(await provider.sha256(body)) : null;
    result.document_root ??= result.page_hash;
  }
  const decodingError = error => ({ status: "ERROR", document_id: documentId, error_message: error instanceof LocalCryptoUnavailable
    ? error.message : `Seal decoding failed: ${error.message}` });
  if (!recovery) {
    try { await readBody(metadata.data); } catch (error) { return decodingError(error); }
  }
  if (metadata.version === "B") {
    if (mlDsaRestriction) return { ...result, status: "ERROR", error_message: "Ethereum verification is unavailable in this build." };
    try {
      const { wallet_address, chain_id, wallet_proof } = metadata;
      const { verifyWalletSignature } = await import("./walletSignature.js");
      if (await walletKeyId(wallet_address, provider.sha256) === metadata.key_id &&
          await matchesDocumentPath(result.page_hash, result.page_number - 1, result.page_count, wallet_proof, result.document_root, provider.sha256) &&
          verifyWalletSignature(metadata.signature, { ...result, wallet_address, chain_id })) {
        return { ...result, status: "VALID", signature_valid: true, metadata_authenticated: true,
          identity_authenticated: false, wallet_address, chain_id };
      }
    } catch (error) {
      return { ...result, status: "ERROR", error_message: error instanceof LocalCryptoUnavailable
        ? error.message : "Ethereum verification is unavailable." };
    }
    return { ...result, status: "INVALID", error_message: "Ethereum signature or page proof failed." };
  }
  const external = !publicKey && externalKey?.scope && externalKey.scope === lookupScope(result);
  if (metadata.version === "4") publicKey = (issuance.localEvaluation ? trustedAuthorities : authorities)[metadata.key_id];
  else if (external) publicKey = externalKey.publicKey;
  else if (demoKeyOnly && metadata.algorithm !== ED25519) publicKey = "";
  const missing = () => ({ ...result, status: "UNVERIFIED", error_message: recovery
    ? `Open the issuer’s ${metadata.algorithm} public key to recover and verify the page.`
    : "No trusted public key available for signature verification" });
  let isValid = false, remembered = false;
  try {
    const reference = sealKeyReference(metadata);
    if (reference && !external && rememberedKeyFor &&
        (!publicKey?.trim() || (defaultKey && !await matchesFingerprint(reference, publicKey, provider.sha256)))) {
      const saved = rememberedKeyFor(metadata);
      if (!saved) return missing();
      publicKey = saved.publicKey;
      remembered = true;
    }
    if (!publicKey?.trim()) return missing();
    const keyMatches = reference ? await matchesFingerprint(reference, publicKey, provider.sha256) : await computeKeyId(publicKey, provider.sha256) === metadata.key_id;
    if (!keyMatches && defaultKey && reference) return missing();
    if (recovery && keyMatches) {
      const message = sealSignatureMessage(metadata, metadata.data, metadata.encoding);
      const prefix = await recoverFalconPrefix(metadata.signature, message, publicKey, metadata.version);
      if (prefix?.length && (!metadata.data.length || prefix.length === recovery)) {
        try { await readBody(concatenate([prefix, metadata.data])); }
        catch (error) { return decodingError(error); }
        isValid = true;
      }
    } else if (!recovery) {
      const message = metadata.version === "4"
        ? attestationMessage(metadata, await pageCommitment(metadata, body, { digest: provider.sha256 }))
        : sealSignatureMessage(metadata, body);
      isValid = keyMatches &&
        await verifySignature(metadata.signature, message, publicKey, metadata.version, external || remembered ? { zip215: false } : undefined, provider.verifyAsync);
    }
  } catch (error) {
    if (error instanceof LocalCryptoUnavailable) return { ...result, status: "ERROR", error_message: error.message };
  }
  if (!isValid) return { ...result, status: "INVALID", error_message: "Digital signature verification failed" };
  return { ...result, status: "VALID", signature_valid: true, metadata_authenticated: true,
    ...(isExampleSeal(publicKey) && { testSigner: true }),
    ...(external ? { externalSource: externalKey.source } : {}),
    ...(metadata.version !== "4" && (remembered || external || (rememberedKeyFor && !defaultKey))
      ? { [nativeVerificationKey]: { publicKey, remembered } } : {}),
    ...(metadata.version === "4" ? { identity_authenticated: true, account_issuer: accountIssuer(metadata, publicKey) } : {}) };
}

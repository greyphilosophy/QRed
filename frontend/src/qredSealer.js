import { PageLayoutError } from "./pdf/pageLayoutError.js";
import { planNativeLookup } from "./external/providers.js";
import { MAX_PDF_SEALS, recordQrCount, SignatureBudgetExceeded } from "./sealBudget.js";
import { decodePageEvidence } from "./pageEvidence.js";
import { recoveryBytes, signatureAlgorithm } from "./signatureProfile.js";
import { qredPayloadCapacity } from "./qredQr.js";
import { encodedBodyCandidates, selectBodyEncoding } from "./sealCompression.js";
import { computeKeyId, sealSignatureMessage } from "./sealSignature.js";
import { withLocalSigner } from "./signingKeys.js";
import { attestationMessage, pageCommitment, decodeFixedBase64 } from "./attestation.js";
import { requireAccountSigning } from "./signingPolicy.js";
import { verifyAsync } from "./localCrypto.js";
import { chunkHeaderBytes, DEFAULT_BOOTSTRAP_URL, MAX_CHUNKS, MAX_SEAL_TEXT_BYTES,
  decodeTransport, encodeBase64Url, encodeChunk, encodeEnvelope, sealEnvelopeOverhead, sealString, sha256, utf8 } from "./sealFormat.js";

export { computeKeyId } from "./sealSignature.js";
export { DEFAULT_BOOTSTRAP_URL } from "./sealFormat.js";

function chunkCount(length, version, preferFourQrPage) {
  const required = recordQrCount(length, version);
  return required > 1 && preferFourQrPage ? Math.max(4, required) : required;
}

async function splitRecord(record, version, preferFourQrPage) {
  if (record.length <= qredPayloadCapacity()) return [record];
  const maximumBody = qredPayloadCapacity() - chunkHeaderBytes(version);
  const count = chunkCount(record.length, version, preferFourQrPage);
  if (count > MAX_CHUNKS) throw new Error("Document exceeds the 4096-seal limit");
  const balancedBody = Math.ceil(record.length / count);
  const balance = preferFourQrPage || balancedBody + chunkHeaderBytes(version) <= qredPayloadCapacity(39);
  const fullDigest = await sha256(record);
  const digest = version === "4" ? fullDigest.subarray(0, 16) : fullDigest;
  const chunks = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    const length = balance ? Math.ceil((record.length - offset) / (count - index)) : maximumBody;
    chunks.push(encodeChunk(digest, index, count, record.subarray(offset, offset + length), version));
    offset += length;
  }
  return chunks;
}

export function canonicalizeText(text) {
  const collapsed = [];
  let previousEmpty = false;
  for (const line of text.split("\n").map((item) => item.trimEnd())) {
    if (!line) {
      if (!previousEmpty) collapsed.push(line);
      previousEmpty = true;
    } else {
      collapsed.push(line);
      previousEmpty = false;
    }
  }
  while (collapsed.length > 0 && !collapsed[0]) collapsed.shift();
  while (collapsed.length > 0 && !collapsed[collapsed.length - 1]) collapsed.pop();
  return collapsed.join("\n");
}

export async function createQRedSeals({ privateKey, publicKey, ...options }) {
  if (options.attestation) return createSignedRecord({ ...options, publicKey });
  return withLocalSigner({ privateKey, publicKey: publicKey || undefined }, signer => createSignedRecord(options, signer));
}

export async function createSignedRecord({
  content, publicKey, issuerDid, pageContext = null, pageEvidence = null, attestation = null,
  timestamp = new Date().toISOString(), bootstrapUrl = DEFAULT_BOOTSTRAP_URL, encodingStrategy = "automatic",
  preferFourQrPage = false, maxPageSeals = MAX_PDF_SEALS, compactSignature = true, plannedHeader,
}, signer) {
  const canonical = canonicalizeText(content);
  const evidence = pageEvidence ? decodePageEvidence(pageEvidence) : null;
  if (evidence && (evidence.text !== canonical || !pageContext)) throw new Error("Page evidence does not match the page text");
  if (!canonical.trim() && !evidence) throw new Error("Cannot seal empty document text");
  if (!["automatic", "plaintext", "zlib", "gzip"].includes(encodingStrategy)) throw new Error(`Unsupported encoding strategy: ${encodingStrategy}`);
  const textBytes = pageEvidence || utf8.encode(canonical);
  if (textBytes.length > MAX_SEAL_TEXT_BYTES) throw new Error("Seal text exceeds the 8 MiB limit");
  if (attestation) requireAccountSigning();
  if (!attestation && !signer) throw new Error("Missing page attestation or local signer");
  const version = attestation ? "4" : signer.version;
  const recovery = recoveryBytes(version);
  if (issuerDid !== undefined && (attestation || version === "B" || !planNativeLookup(issuerDid, signatureAlgorithm(version)))) {
    throw new Error("Invalid public key identifier");
  }
  const metadata = {
    version, algorithm: signatureAlgorithm(version), timestamp: attestation?.timestamp || timestamp,
    key_id: version === "B" ? signer.key_id : attestation?.key_id || await computeKeyId(attestation ? publicKey : signer.publicKey),
    ...(issuerDid !== undefined ? { issuer_did: issuerDid } : {}),
    ...(evidence ? { page_evidence: true } : {}),
    pdf: Boolean(pageContext), page_number: pageContext?.pageNumber ?? null,
    page_count: pageContext?.pageCount ?? null,
    document_root: pageContext?.pageCount > 1 ? pageContext.documentRoot : null,
  };
  let signature;
  if (attestation) {
    Object.assign(metadata, { identity: attestation.identity });
    signature = decodeFixedBase64(attestation.signature, 64);
    const commitment = await pageCommitment(metadata, textBytes);
    if (await computeKeyId(attestation.public_key) !== metadata.key_id ||
        !await verifyAsync(signature, attestationMessage(metadata, commitment), decodeFixedBase64(attestation.public_key, 32))) {
      throw new Error("QRed attestation does not match this page");
    }
  } else if (version === "B") {
    Object.assign(metadata, { wallet_address: signer.wallet_address, chain_id: signer.chain_id, wallet_proof: pageContext.proof });
    signature = pageContext.signature;
  } else if (!recovery) {
    signature = await signer.sign(sealSignatureMessage(metadata, textBytes));
  }
  const preferFour = Boolean(pageContext && preferFourQrPage);
  const measure = async (body, encoding) => {
    const record = encodeEnvelope(metadata, signature, body, encoding, { compactSignature });
    const chunks = await splitRecord(record, version, preferFour);
    return { chunks, recordBytes: record.length, qr_count: chunks.length, payload_bytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0) };
  };
  // Message recovery signs the selected encoding once. Entropy and signer errors propagate
  // outside the optional compression fallback.
  const estimateMrm = body => {
    const recordBytes = sealEnvelopeOverhead({ version, multiple: metadata.page_count > 1 }) + Math.max(body.length, recovery);
    const count = chunkCount(recordBytes, version, preferFour);
    return { recordBytes, qr_count: count, payload_bytes: recordBytes + (count > 1 ? count * chunkHeaderBytes(version) : 0) };
  };
  const { candidates, failures } = await encodedBodyCandidates(textBytes, encodingStrategy, recovery ? estimateMrm : measure);
  const selected = selectBodyEncoding({ candidates, failures }, encodingStrategy);
  if (recovery) {
    const prefix = selected.body.subarray(0, recovery);
    const suffix = selected.body.subarray(recovery);
    signature = await signer.sign(sealSignatureMessage(metadata, suffix, selected.encoding), prefix);
    Object.assign(selected, await measure(suffix, selected.encoding));
  }
  if (pageEvidence && plannedHeader !== undefined &&
      recordQrCount(selected.recordBytes, version) > recordQrCount(plannedHeader + selected.body.length, version)) {
    throw new SignatureBudgetExceeded("Full signature requires a new page evidence budget");
  }
  if (pageContext && selected.qr_count > maxPageSeals) {
    throw new PageLayoutError([{ pageNumber: pageContext.pageNumber,
      reason: `The signed page exceeds the ${maxPageSeals}-QR limit. Choose seal sheets or split this page's content.` }]);
  }
  const plaintext = candidates.find(item => item.encoding === "plaintext");
  return {
    ...metadata, ...(recovery ? { uncompressed_body_bytes: textBytes.length } : {}),
    ...(evidence ? { evidence } : {}), bootstrap_url: (bootstrapUrl || DEFAULT_BOOTSTRAP_URL).split("#")[0],
    document_id: decodeTransport(selected.chunks[0]).document_id,
    payload_json: JSON.stringify({ ...metadata, signature: encodeBase64Url(signature), content: canonical }),
    seals: selected.chunks.map(chunk => sealString(chunk, bootstrapUrl)),
    total_seals: selected.qr_count, encoding: selected.encoding, encoding_strategy: encodingStrategy,
    estimated_qr_count: selected.qr_count, payload_bytes: selected.payload_bytes,
    uncompressed_payload_bytes: plaintext?.payload_bytes ?? null,
    compression_savings_pct: plaintext ? Math.round((1 - selected.payload_bytes / plaintext.payload_bytes) * 100) : null,
    candidate_reports: [...candidates.map(({ encoding, qr_count, payload_bytes }) => ({ encoding, qr_count, payload_bytes })), ...failures],
  };
}

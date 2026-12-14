import { withProvider } from "./session.mjs";
import { bytesEqual, bytesToHex, concatenate, decodeEnvelope, decodeTransport, isSealFragment,
  MAX_CHUNKS, MAX_ENVELOPE_BYTES, MAX_QR_PAYLOAD_BYTES, qrPayloadBytes, strictUtf8, utf8 } from "../../frontend/src/sealFormat.js";
import { decodeSigningKey, signingKeyAlgorithm } from "../../frontend/src/signingKeys.js";
import { localSealVersion } from "../../frontend/src/signatureProfile.js";
import { sealSignatureMessage } from "../../frontend/src/sealSignature.js";
import { decodeDocumentBundle } from "../../frontend/src/documentBundle.js";
import { decompressBytes } from "../../frontend/src/sealCompression.js";
import { decodePageEvidence } from "../../frontend/src/pageEvidence.js";

function check(condition) {
  if (!condition) throw new Error("Record check failed");
}

function frame(value) {
  check(typeof value === "string" && value.length <= 8192);
  const fragment = value.slice(value.indexOf("#") + 1);
  check(isSealFragment(fragment));
  const bytes = qrPayloadBytes(fragment);
  check(bytes.length <= MAX_QR_PAYLOAD_BYTES);
  // The browser also calculates a synchronous UI grouping ID for single seals.
  if (String.fromCharCode(bytes[2]) === "S") {
    if (String.fromCharCode(bytes[0]) === "q") bytes[0] = "Q".charCodeAt(0);
    return decodeEnvelope(bytes);
  }
  return decodeTransport(bytes);
}

async function collect(seals, service) {
  const first = frame(seals[0]);
  check(first.version === service.version || first.document_bundle);
  if (!first.multipart) {
    check(seals.length === 1);
    return [first];
  }
  check(first.total_chunks === seals.length);
  const pieces = new Array(seals.length);
  let size = 0;
  for (const value of seals) {
    const part = frame(value);
    check(part.multipart && part.version === first.version && part.total_chunks === seals.length &&
      bytesEqual(part.digest, first.digest) && !pieces[part.chunk_number]);
    size += part.data.length;
    check(size <= MAX_ENVELOPE_BYTES);
    pieces[part.chunk_number] = part.data;
  }
  const packet = concatenate(pieces);
  check(bytesEqual(await service.sha256(packet), first.digest));
  if (first.document_bundle) return decodeDocumentBundle(packet);
  return [decodeEnvelope(packet)];
}

async function merkleRoot(service, leaves) {
  let level = leaves;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const pair = level[i] + (level[i + 1] ?? level[i]);
      next.push(bytesToHex(await service.sha256(utf8.encode(pair))));
    }
    level = next;
  }
  return level[0];
}

export async function verifyRecords(seals, publicKey) {
  check(Array.isArray(seals) && seals.length > 0 && seals.length <= MAX_CHUNKS);
  check(typeof publicKey === "string" && publicKey.length <= 4096);
  const version = localSealVersion(signingKeyAlgorithm(publicKey));
  const key = decodeSigningKey(publicKey, "public");
  const input = seals.slice();
  return withProvider(version, async service => {
    const id = bytesToHex((await service.sha256(key)).subarray(0, 8));
    const pages = await collect(input, service);
    const hashes = [];
    for (const page of pages) {
      check(page.version === version && page.key_id === id);
      const body = page.encoding === "plaintext" ? page.data : await decompressBytes([page.data], page.encoding);
      check(await service.verify(key, page.signature, sealSignatureMessage(page, body)));
      if (page.page_evidence) decodePageEvidence(body);
      else strictUtf8.decode(body);
      if (pages.length > 1) hashes.push(bytesToHex(await service.sha256(body)));
    }
    if (pages.length > 1) check(await merkleRoot(service, hashes) === pages[0].document_root);
    return {
      status: "signature-verified", algorithm: service.algorithm, records: pages.length,
      partialDocument: pages[0].page_count > pages.length, issuerChecked: false, visibleContentChecked: false,
    };
  });
}

import { bytesEqual, concatenate, decodeEnvelope, decodeTransport, encodeChunk,
  MAX_ENVELOPE_BYTES, MAX_QR_PAYLOAD_BYTES, qrPayloadBytes, sealString, sha256 } from "./sealFormat.js";

// Optical retries change the carrier, never the signed envelope. Refuse a
// truncated, conflicting or mixed set before reconstructing any page bytes.
export async function inspectPageSealEnvelope(seals) {
  if (!Array.isArray(seals) || !seals.length) {
    throw new Error("Invalid watermark transport");
  }
  const chunks = seals.map(seal => decodeTransport(qrPayloadBytes(seal)));
  const first = chunks[0], unique = new Map();
  if (first.document_bundle || first.seal_sheet || !["3", "4"].includes(first.version)) {
    throw new Error("Expected original-page seals");
  }
  let length = 0;
  for (const chunk of chunks) {
    if (chunk.seal_sheet || chunk.document_bundle || chunk.document_id !== first.document_id ||
        chunk.version !== first.version || chunk.total_chunks !== first.total_chunks ||
        chunk.multipart !== first.multipart) throw new Error("Mixed page seals");
    const previous = unique.get(chunk.chunk_number);
    if (previous && !bytesEqual(previous.bytes, chunk.bytes)) throw new Error("Conflicting page seals");
    if (!previous) length += chunk.multipart ? chunk.data.length : chunk.bytes.length;
    if (length > MAX_ENVELOPE_BYTES) throw new Error("Page seal exceeds the size limit");
    unique.set(chunk.chunk_number, chunk);
  }
  if (unique.size !== first.total_chunks) throw new Error("Incomplete page seals");
  const envelope = first.multipart
    ? concatenate(Array.from({ length: first.total_chunks }, (_, index) => unique.get(index).data))
    : first.bytes;
  const digest = (await sha256(envelope)).subarray(0, first.version === "4" ? 16 : 32);
  if (first.multipart && !bytesEqual(digest, first.digest)) throw new Error("Page seal digest mismatch");
  const metadata = decodeEnvelope(envelope);
  if (metadata.version !== first.version || !metadata.pdf) throw new Error("Expected a signed PDF page");
  const bootstrap = seals[0].includes("#") ? seals[0].split("#")[0] : undefined;
  // Keep the validated bytes private to this handle. Several optical
  // candidates can share one completeness/digest check without admitting an
  // arbitrary unvalidated envelope or mutating the caller's signed record.
  return {
    version: first.version,
    envelopeBytes: envelope.length,
    partLengths: first.multipart
      ? Array.from({ length: first.total_chunks }, (_, index) => unique.get(index).data.length)
      : [envelope.length],
    repack(partLengths) {
      if (!Array.isArray(partLengths) || partLengths.length < 2 || partLengths.length > 4 ||
          partLengths.some(size => !Number.isSafeInteger(size) || size < 1) ||
          partLengths.reduce((total, size) => total + size, 0) !== envelope.length) {
        throw new Error("Invalid watermark part lengths");
      }
      let offset = 0;
      return partLengths.map((size, index) => {
        const bytes = encodeChunk(digest, index, partLengths.length,
          envelope.subarray(offset, offset + size), first.version);
        offset += size;
        if (bytes.length > MAX_QR_PAYLOAD_BYTES) throw new Error("Watermark transport exceeds QR capacity");
        return sealString(bytes, bootstrap);
      });
    },
  };
}

export async function repackPageSeals(seals, count = 4) {
  if (!Number.isInteger(count) || count < 2 || count > 4) throw new Error("Invalid watermark transport");
  const info = await inspectPageSealEnvelope(seals);
  let remaining = info.envelopeBytes;
  const lengths = Array.from({ length: count }, (_, index) => {
    const size = Math.ceil(remaining / (count - index));
    remaining -= size;
    return size;
  });
  return info.repack(lengths);
}

export async function repackPageSealsWithLengths(seals, partLengths) {
  return (await inspectPageSealEnvelope(seals)).repack(partLengths);
}

// UI/result metadata must describe the actual printed transport. The signed
// metadata and evidence stay on the original result unchanged.
export function withPageSealTransport(record, seals) {
  const payloadBytes = seals.reduce((sum, seal) => sum + qrPayloadBytes(seal).length, 0);
  const uncompressedPayloadBytes = record.encoding === "plaintext" ? payloadBytes : record.uncompressed_payload_bytes;
  return { ...record, seals,
    document_id: decodeTransport(qrPayloadBytes(seals[0])).document_id,
    total_seals: seals.length, estimated_qr_count: seals.length, payload_bytes: payloadBytes,
    ...(uncompressedPayloadBytes ? {
      uncompressed_payload_bytes: uncompressedPayloadBytes,
      compression_savings_pct: Math.round((1 - payloadBytes / uncompressedPayloadBytes) * 100),
    } : {}),
    ...(record.candidate_reports ? { candidate_reports: record.candidate_reports.map(candidate =>
      candidate.encoding === record.encoding ? { ...candidate, qr_count: seals.length, payload_bytes: payloadBytes } : candidate) } : {}),
  };
}

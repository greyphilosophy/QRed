import { bytesEqual, concatenate, decodeEnvelope, decodeTransport, encodeChunk,
  MAX_ENVELOPE_BYTES, MAX_QR_PAYLOAD_BYTES, qrPayloadBytes, sealString, sha256 } from "./sealFormat.js";

// Optical retries change the carrier, never the signed envelope. Refuse a
// truncated, conflicting or mixed set before reconstructing any page bytes.
export async function repackPageSeals(seals, count = 4) {
  if (!Array.isArray(seals) || !seals.length || !Number.isInteger(count) || count < 2 || count > 4) {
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
  let offset = 0;
  return Array.from({ length: count }, (_, index) => {
    const size = Math.ceil((envelope.length - offset) / (count - index));
    const bytes = encodeChunk(digest, index, count, envelope.subarray(offset, offset + size), first.version);
    offset += size;
    if (bytes.length > MAX_QR_PAYLOAD_BYTES) throw new Error("Watermark transport exceeds QR capacity");
    return sealString(bytes, bootstrap);
  });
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

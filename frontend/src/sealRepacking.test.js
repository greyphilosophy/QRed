import { signAsync } from "@noble/ed25519";
import { describe, expect, it } from "vitest";
import { createQRedSeals } from "./qredSealer.js";
import { generateSigningKeyPair } from "./signingKeys.js";
import { inspectPageSealEnvelope, repackPageSeals, repackPageSealsWithLengths,
  withPageSealTransport } from "./sealRepacking.js";
import { attestationMessage, pageCommitment } from "./attestation.js";
import { encodePageEvidence } from "./pageEvidence.js";
import { verifyQRedSeals } from "./qredVerifier.js";
import { bytesEqual, concatenate, decodeBase64Url, decodeTransport, encodeBase64Url,
  encodeChunk, qrPayloadBytes, sealSheetString, sealString, sha256 } from "./sealFormat.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const timestamp = "2026-10-20T00:00:00.000Z";
const pageContext = { pageNumber: 2, pageCount: 3, documentRoot: "ab".repeat(32) };
const envelopeOf = seals => {
  const chunks = seals.map(seal => decodeTransport(qrPayloadBytes(seal))).sort((a, b) => a.chunk_number - b.chunk_number);
  return chunks[0].multipart ? concatenate(chunks.map(chunk => chunk.data)) : chunks[0].bytes;
};

async function record(version, text = "Fictional equipment register. Reference 2047.") {
  const pageEvidence = encodePageEvidence({ text, width: 612, height: 792,
    layout: { mode: 3, lines: [{ x: .1, y: .1, width: .7, height: .03 }] },
    ocrReadings: [{ line: 0, observed: "Fictional equipment register. Reference 2O47." }] });
  if (version === "3") return createQRedSeals({ ...keys, content: text, pageEvidence, timestamp,
    pageContext, encodingStrategy: "plaintext", bootstrapUrl: "https://example.test/check" });
  const metadata = { version: "4", pdf: true, page_evidence: true,
    page_number: 2, page_count: 3, document_root: pageContext.documentRoot,
    key_id: "da522162396ab2d0", timestamp, identity: { provider: "google", email: "demo@example.test",
      name: "Fictional Operator", name_source: "google", subject: "repacking-demo" } };
  const signature = await signAsync(attestationMessage(metadata, await pageCommitment(metadata, pageEvidence)), decodeBase64Url(keys.privateKey));
  return createQRedSeals({ content: text, pageEvidence, pageContext, encodingStrategy: "plaintext",
    bootstrapUrl: "https://example.test/check",
    attestation: { ...metadata, public_key: keys.publicKey, signature: encodeBase64Url(signature) } });
}

describe("optical page-seal repacking", () => {
  it.each(["3", "4"])("preserves every signed v%s byte, evidence and membership when one QR becomes four", async version => {
    const original = await record(version), before = structuredClone(original);
    expect(original.seals).toHaveLength(1);
    const seals = await repackPageSeals(original.seals);
    expect(seals).toHaveLength(4);
    expect(seals.every(seal => seal.startsWith("https://example.test/check#"))).toBe(true);
    expect(bytesEqual(envelopeOf(seals), envelopeOf(original.seals))).toBe(true);
    const sizes = seals.map(seal => qrPayloadBytes(seal).length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    const trust = { da522162396ab2d0: keys.publicKey };
    const first = await verifyQRedSeals(original.seals, keys.publicKey, trust);
    const after = await verifyQRedSeals(seals.toReversed(), keys.publicKey, trust);
    expect(first.status).toBe("VALID");
    expect(after).toMatchObject({ status: "VALID", content: first.content,
      page_hash: first.page_hash, timestamp, key_id: first.key_id,
      document_root: first.document_root, page_number: 2, page_count: 3,
      signature_valid: true, metadata_authenticated: true });
    expect(after.evidence).toEqual(first.evidence);
    if (version === "4") expect(after).toMatchObject({ identity_authenticated: true, identity: first.identity });
    expect(original).toEqual(before);
  });

  it.each(["3", "4"])("reassembles and rebalances a complete reversed v%s multipart set", async version => {
    const original = await record(version, "Literal record content. ".repeat(145).trim());
    expect(original.seals.length).toBeGreaterThan(1);
    const seals = await repackPageSeals([...original.seals.toReversed(), original.seals[0]]);
    expect(seals).toHaveLength(4);
    expect(envelopeOf(seals)).toEqual(envelopeOf(original.seals));
  });

  it.each([
    ["ML-DSA-65", "6", 2],
    ["ML-DSA-44", "7", 1],
  ])("rebalances an %s record into four watermarks without resigning", async (algorithm, version, count) => {
    const pair = await generateSigningKeyPair(algorithm);
    const content = "Fictional equipment register. Reference 2047.";
    const original = await createQRedSeals({ ...pair, content, timestamp, pageContext });
    expect(original.seals).toHaveLength(count);
    const balanced = await repackPageSeals(original.seals.toReversed());
    const lengths = (await inspectPageSealEnvelope(balanced)).partLengths;
    lengths[0] -= 100;
    lengths[3] += 100;
    const unequal = await repackPageSealsWithLengths(balanced, lengths);
    expect((await inspectPageSealEnvelope(unequal)).partLengths).toEqual(lengths);
    for (const seals of [balanced, unequal]) {
      expect(seals).toHaveLength(4);
      expect(envelopeOf(seals)).toEqual(envelopeOf(original.seals));
      expect(await verifyQRedSeals(seals, pair.publicKey))
        .toMatchObject({ status: "VALID", version, content, page_number: 2, page_count: 3 });
    }
  });

  it.each(["3", "4"])("retains v%s evidence, signature and identity with unequal part lengths", async version => {
    const original = await record(version), before = structuredClone(original);
    const size = envelopeOf(original.seals).length;
    const lengths = [30, 40, 50, size - 120];
    const seals = await repackPageSealsWithLengths(original.seals, lengths);
    expect(seals.map(seal => decodeTransport(qrPayloadBytes(seal)).data.length)).toEqual(lengths);
    expect(envelopeOf(seals)).toEqual(envelopeOf(original.seals));
    const trust = { da522162396ab2d0: keys.publicKey };
    const first = await verifyQRedSeals(original.seals, keys.publicKey, trust);
    const after = await verifyQRedSeals(seals.toReversed(), keys.publicKey, trust);
    expect(after).toMatchObject({ status: "VALID", content: first.content, page_hash: first.page_hash,
      signature_valid: true, metadata_authenticated: true, document_root: first.document_root,
      page_number: 2, page_count: 3, timestamp, key_id: first.key_id, evidence: first.evidence });
    if (version === "4") expect(after).toMatchObject({ identity_authenticated: true, identity: first.identity });
    expect(original).toEqual(before);
    expect(lengths).toEqual([30, 40, 50, size - 120]);
  });

  // Keep the validated bytes private to this handle. Several optical
  // candidates can share one completeness/digest check without admitting an
  // arbitrary unvalidated envelope or mutating the caller's signed record.
  it("bounds explicit lengths and keeps validated envelope bytes private across retries", async () => {
    const original = await record("3"), info = await inspectPageSealEnvelope(original.seals);
    const size = info.envelopeBytes, lengths = [30, 40, 50, size - 120];
    expect(info).toMatchObject({ version: "3", envelopeBytes: envelopeOf(original.seals).length });
    expect(info).not.toHaveProperty("envelope");
    const first = info.repack(lengths);
    info.partLengths[0] = 0;
    expect(info.repack(lengths)).toEqual(first);
    for (const invalid of [undefined, [size], [0, size], [1.5, size - 1.5],
      [30, 40, 50, size - 121], [1, 1, 1, 1, size - 4]]) {
      expect(() => info.repack(invalid)).toThrow("part lengths");
    }
    const large = await record("3", "Literal record content. ".repeat(145).trim());
    const largeSize = envelopeOf(large.seals).length;
    await expect(repackPageSealsWithLengths(large.seals, [largeSize - 3, 1, 1, 1]))
      .rejects.toThrow("QR capacity");
  });

  // Optical retries change the carrier, never the signed envelope. Refuse a
  // truncated, conflicting or mixed set before reconstructing any page bytes.
  it("rejects missing, mixed, conflicting, corrupted and sheet carriers instead of wrapping them", async () => {
    const a = await record("3"), b = await record("3", "Other fictional record.");
    const four = await repackPageSeals(a.seals);
    const damaged = qrPayloadBytes(four[0]); damaged[damaged.length - 1] ^= 1;
    await expect(repackPageSeals(four.slice(1))).rejects.toThrow("Incomplete");
    await expect(repackPageSeals([...four, sealString(damaged)])).rejects.toThrow("Conflicting");
    await expect(repackPageSeals([sealString(damaged), ...four.slice(1)])).rejects.toThrow("digest mismatch");
    await expect(repackPageSeals([a.seals[0], b.seals[0]])).rejects.toThrow("Mixed");
    await expect(repackPageSeals(a.seals.map(sealSheetString))).rejects.toThrow("original-page");
    const v4Chunks = await repackPageSeals((await record("4")).seals);
    await expect(repackPageSeals([four[0], ...v4Chunks.slice(1)])).rejects.toThrow("Mixed");
  });

  it("rejects a transport whose digest is valid but whose envelope version differs", async () => {
    const original = await record("4"), envelope = envelopeOf(original.seals), digest = await sha256(envelope);
    const middle = Math.ceil(envelope.length / 2);
    const mismatch = [envelope.subarray(0, middle), envelope.subarray(middle)]
      .map((data, i) => sealString(encodeChunk(digest, i, 2, data, "3")));
    await expect(repackPageSeals(mismatch)).rejects.toThrow("signed PDF page");
  });

  // UI/result metadata must describe the actual printed transport. The signed
  // metadata and evidence stay on the original result unchanged.
  it("updates printed IDs/counts/byte totals and selected-encoding reports without changing the input", async () => {
    const original = await record("3"), seals = await repackPageSeals(original.seals);
    const printed = withPageSealTransport(original, seals);
    expect(printed.document_id).toBe(decodeTransport(qrPayloadBytes(seals[0])).document_id);
    expect(printed.document_id).not.toBe(original.document_id);
    expect(printed.total_seals).toBe(4);
    expect(printed.estimated_qr_count).toBe(4);
    expect(printed.payload_bytes).toBe(seals.reduce((sum, seal) => sum + qrPayloadBytes(seal).length, 0));
    expect(printed.uncompressed_payload_bytes).toBe(printed.payload_bytes);
    expect(printed.compression_savings_pct).toBe(0);
    expect(printed.candidate_reports.find(candidate => candidate.encoding === printed.encoding))
      .toMatchObject({ qr_count: 4, payload_bytes: printed.payload_bytes });
    expect(printed.payload_json).toBe(original.payload_json);
    expect(original.total_seals).toBe(1);
  });
});

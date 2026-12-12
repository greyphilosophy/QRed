import { createPublicKey, verify as verifyNode } from "node:crypto";
import { generateSigningKeyPair } from "./signingKeys.js";
import { createDocumentBundle } from "./documentBundle.js";
import { qredPayloadFromScanResult } from "./qr/qrPayload.js";
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { createQRedSeals } from "./qredSealer.js";
import { decodeSeal, verifyQRedSeals } from "./qredVerifier.js";
import { concatenate, decodeEnvelope, decodeTransport, encodeChunk, encodeEnvelope, encodeMetadata, qrPayloadBytes, sealSheetString, sealString, sha256, strictUtf8, utf8 } from "./sealFormat.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=" };
const metadata = { timestamp: "2026-10-20T17:55:14.123Z", key_id: "0011223344556677" };

it("uses fixed binary metadata with exact millisecond time and raw key bytes", () => {
  const bytes = encodeMetadata(metadata);
  expect(bytes.length).toBe(17);
  expect(Buffer.from(bytes.subarray(9)).toString("hex")).toBe(metadata.key_id);
  const record = encodeEnvelope(metadata, new Uint8Array(64), new Uint8Array([65]), "plaintext");
  const parsed = decodeEnvelope(record);
  expect(parsed).toMatchObject({ timestamp: metadata.timestamp, key_id: metadata.key_id, pdf: false, page_number: null, page_count: null });
  expect(strictUtf8.decode(parsed.data)).toBe("A");
});

it("encodes 48-bit millisecond timestamps and a 128-bit multipage root", () => {
  const context = { ...metadata, version: "4", pdf: true, page_number: 2, page_count: 3, document_root: "a1".repeat(32) };
  const encoded = encodeMetadata(context);
  expect(encoded).toHaveLength(35);
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const decodedTime = view.getUint32(1) * 65536 + view.getUint16(5);
  expect(decodedTime).toBe(Date.parse(metadata.timestamp));
  expect(Buffer.from(encoded.subarray(19, 35)).toString("hex")).toBe("a1".repeat(16));
  const full = encodeEnvelope({ ...context, identity: { provider: "google", name_source: "google",
    email: "a@b.org", name: "A", subject: "123" } }, new Uint8Array(64),
    new Uint8Array([65]), "plaintext");
  const parsed = decodeEnvelope(full);
  expect(parsed.document_root).toBe("a1".repeat(16));
  expect(parsed.timestamp).toBe(metadata.timestamp);
});

it("uses 40-byte legacy QRC3 framing and compact 24-byte QRC4 framing", () => {
  const body = new Uint8Array([65]);
  const old = encodeChunk(new Uint8Array(32), 0, 2, body, "3");
  const compact = encodeChunk(new Uint8Array(16), 0, 2, body, "4");
  expect(old).toHaveLength(41);
  expect(compact).toHaveLength(25);
  expect(decodeTransport(old)).toMatchObject({ version: "3", chunk_number: 0, total_chunks: 2 });
  expect(decodeTransport(compact)).toMatchObject({ version: "4", chunk_number: 0, total_chunks: 2 });
  expect(decodeTransport(old).digest).toHaveLength(32);
  expect(decodeTransport(compact).digest).toHaveLength(16);
});

it.each([0, 3, 4, 20, 21, 84, 85])("rejects a record truncated to %i bytes", length => {
  const record = encodeEnvelope(metadata, new Uint8Array(64), new Uint8Array([65]), "plaintext");
  expect(() => decodeEnvelope(record.slice(0, length))).toThrow();
});

it.each([4, 9, 11, 12, 15, 16, 128, 255])("rejects unsupported or inconsistent flags %i", flags => {
  const record = encodeEnvelope(metadata, new Uint8Array(64), new Uint8Array([65]), "plaintext");
  record[4] = flags;
  expect(() => decodeEnvelope(record)).toThrow();
});

it("rejects timestamps beyond 48-bit QRS4, without changing legacy QRS3", () => {
  expect(() => encodeMetadata({ ...metadata, version: "4", timestamp: "+012000-01-01T00:00:00.000Z" }))
    .toThrow(/timestamp/);
  const legacy = encodeEnvelope(metadata, new Uint8Array(64), new Uint8Array([65]), "plaintext");
  legacy.fill(255, 5, 13);
  expect(() => decodeEnvelope(legacy)).toThrow(/timestamp/);
});

it.each([[0, 0], [0, 1], [2, 2], [0, 4097]])("rejects malformed chunk index %i / count %i", (index, count) => {
  const bytes = encodeChunk(new Uint8Array(32), 0, 2, new Uint8Array([65]));
  const view = new DataView(bytes.buffer);
  view.setUint16(36, index); view.setUint16(38, count);
  expect(() => decodeTransport(bytes)).toThrow(/index\/count/);
});

// Seal strings need canonical spelling so equivalent encodings cannot disguise conflicting scans.
it("rejects noncanonical or appended copyable data and invalid UTF-8", async () => {
  const { seals } = await createQRedSeals({ ...keys, content: "Valid", encodingStrategy: "plaintext" });
  for (const seal of [seals[0] + "=", seals[0] + "&ts=bad", "QRED3:%%%", "QRED3:A".repeat(4000)]) expect(decodeSeal(seal)).toBeNull();
  const bytes = qrPayloadBytes(seals[0]); bytes[85] = 255;
  expect(await verifyQRedSeals([sealString(bytes)], keys.publicKey)).toMatchObject({ status: "ERROR" });
});

describe("signed multipage context", () => {
  it.each([22, 24, 25])("rejects alterations to page number, count, or root at byte %i", async offset => {
    const { seals } = await createQRedSeals({ ...keys, content: "Page body", encodingStrategy: "plaintext",
      pageContext: { pageNumber: 1, pageCount: 3, documentRoot: "a1".repeat(32) } });
    const bytes = qrPayloadBytes(seals[0]); bytes[offset] ^= 1;
    expect(await verifyQRedSeals([sealString(bytes)], keys.publicKey)).toMatchObject({ status: "INVALID", metadata_authenticated: false });
  });

  it.each([[0, 2], [3, 2], [1, 0], [1, 65536]])("rejects invalid page position %i / %i", async (pageNumber, pageCount) => {
    await expect(createQRedSeals({ ...keys, content: "Page body", pageContext: { pageNumber, pageCount, documentRoot: "a1".repeat(32) } })).rejects.toThrow(/page position/);
  });

  it("stores a full root once for multipage records, derives single-page hashes, and distinguishes identical pages", async () => {
    const text = "Identical page text";
    const single = await createQRedSeals({ ...keys, content: text, timestamp: metadata.timestamp, encodingStrategy: "plaintext", pageContext: { pageNumber: 1, pageCount: 1 } });
    const recovered = await verifyQRedSeals(single.seals, keys.publicKey);
    expect(recovered).toMatchObject({ status: "VALID", pdf: true, page_number: 1, page_count: 1 });
    expect(recovered.document_root).toBe(recovered.page_hash);
    expect(recovered.page_hash).toHaveLength(64);
    const pages = await Promise.all([1, 2].map(pageNumber => createQRedSeals({ ...keys, content: text, timestamp: metadata.timestamp, encodingStrategy: "plaintext",
      pageContext: { pageNumber, pageCount: 2, documentRoot: "a1".repeat(32) } })));
    expect(pages[0].document_id).not.toBe(pages[1].document_id);
    for (const [index, page] of pages.entries()) {
      expect(qrPayloadBytes(page.seals[0]).length - qrPayloadBytes(single.seals[0]).length).toBe(36);
      expect(await verifyQRedSeals(page.seals, keys.publicKey)).toMatchObject({ status: "VALID", content: text, page_number: index + 1, page_count: 2, document_root: "a1".repeat(32) });
    }
  });
});

describe("QRS6 local signatures", () => {
  const content = "Fictional delivery year 2037";
  const options = { content, timestamp: metadata.timestamp, encodingStrategy: "plaintext" };
  const assemble = seals => concatenate(seals.map(seal => decodeSeal(seal).data));

  it("verifies independently with OpenSSL and round-trips both QR byte and text inputs", async () => {
    const pair = await generateSigningKeyPair("ML-DSA-65");
    const result = await createQRedSeals({ ...options, privateKey: pair.privateKey });
    expect(result).toMatchObject({ version: "6", algorithm: "ML-DSA-65", total_seals: 2 });
    const record = assemble(result.seals);
    expect(strictUtf8.decode(record.slice(0, 4))).toBe("QRS6");
    const pub = pair.publicKey.split(":")[1];
    const key = createPublicKey({ key: { kty: "AKP", alg: "ML-DSA-65", pub }, format: "jwk" });
    const message = concatenate([utf8.encode("QRed signed document v6\0"), record.slice(4, 21), utf8.encode(content)]);
    expect(verifyNode(null, message, key, record.slice(21, 3330))).toBe(true);
    for (const seal of result.seals) {
      expect(seal).toContain("#QRED6:");
      expect(qredPayloadFromScanResult({ binaryData: qrPayloadBytes(seal) })).toBe(seal);
      expect(qredPayloadFromScanResult({ data: seal })).toBe(seal);
      expect(decodeSeal(seal.replace("QRED6:", "QRED3:"))).toBeNull();
    }
    const reversed = result.seals.map(sealSheetString).reverse();
    expect(await verifyQRedSeals(reversed, pair.publicKey)).toMatchObject({
      status: "VALID", signature_valid: true, metadata_authenticated: true, content, algorithm: "ML-DSA-65",
    });
    expect(await verifyQRedSeals(reversed.slice(1), pair.publicKey)).toMatchObject({ status: "INCOMPLETE" });
    expect(await verifyQRedSeals(reversed)).toMatchObject({ status: "UNVERIFIED", signature_valid: false });
    for (const wrong of [keys.publicKey, (await generateSigningKeyPair("ML-DSA-65")).publicKey]) {
      expect(await verifyQRedSeals(reversed, wrong)).toMatchObject({ status: "INVALID", signature_valid: false });
    }
  });

  it("rejects changed year, timestamp, page, signature and version even with a fresh transport digest", async () => {
    const pair = await generateSigningKeyPair("ML-DSA-65");
    const { seals } = await createQRedSeals({ ...options, ...pair,
      pageContext: { pageNumber: 1, pageCount: 2, documentRoot: "11".repeat(32) } });
    const record = assemble(seals);
    // Rebuild the unsigned outer digest so this exercises signature verification.
    async function repack(bytes, version = "6") {
      const digest = await sha256(bytes);
      return [bytes.slice(0, 1700), bytes.slice(1700)].map((part, index) =>
        sealString(encodeChunk(digest, index, 2, part, version)));
    }
    expect(await verifyQRedSeals(await repack(record), pair.publicKey)).toMatchObject({ status: "VALID" });
    for (const offset of [record.length - 1, 12, 22, 25, 57]) {
      const changed = record.slice();
      changed[offset] ^= offset === record.length - 1 ? 5 : 1;
      expect(await verifyQRedSeals(await repack(changed), pair.publicKey)).toMatchObject({
        status: "INVALID", signature_valid: false, metadata_authenticated: false,
      });
    }
    expect(await verifyQRedSeals(await repack(record, "3"), pair.publicKey)).toMatchObject({ status: "ERROR" });
    expect(() => decodeEnvelope(record.slice(0, 57 + 3309))).toThrow(/truncated/i);
    expect(() => encodeEnvelope({ ...metadata, version: "6" }, new Uint8Array(64), utf8.encode(content), "plaintext")).toThrow();
    expect(() => encodeEnvelope({ ...metadata, version: "3", algorithm: "ML-DSA-65" }, new Uint8Array(64), utf8.encode(content), "plaintext")).toThrow();
  });

  it("preserves ML-DSA-65 page signatures in compressed document bundles and separates demo trust", async () => {
    const pair = await generateSigningKeyPair("ML-DSA-65");
    const pages = await Promise.all([1, 2].map(pageNumber => createQRedSeals({
      ...pair, timestamp: metadata.timestamp, content: content.repeat(80), encodingStrategy: "gzip",
      pageContext: { pageNumber, pageCount: 2, documentRoot: "11".repeat(32) },
    })));
    const { seals } = await createDocumentBundle(pages);
    const demo = await verifyQRedSeals(seals, keys.publicKey, undefined, { demoKeyOnly: true });
    expect(demo.status).toBe("UNVERIFIED");
    const checked = await verifyQRedSeals(seals, pair.publicKey);
    expect(checked.status).toBe("VALID");
    expect(checked.pages.map(page => page.page_number)).toEqual([1, 2]);
    for (const [i, page] of checked.pages.entries()) {
      expect(page).toMatchObject({ version: "6", signature_valid: true, content: content.repeat(80) });
      expect(page.record_id).toBe((await verifyQRedSeals(pages[i].seals, pair.publicKey)).record_id);
      expect(page.document_id).toMatch(/^H-[a-f0-9]{64}$/);
    }
  });
});

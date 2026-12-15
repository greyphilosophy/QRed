import { createHash, createPublicKey, verify as verifyNode } from "node:crypto";
import * as hintCodec from "./signatureHintCodec.js";
import { compactSignatureBytes, packSignatureHints, unpackSignatureHints } from "./signatureHintCodec.js";
import { decodeSigningKey, generateSigningKeyPair, signLocal } from "./signingKeys.js";
import { computeKeyId, sealSignatureMessage } from "./sealSignature.js";
import { planLookup } from "./external/providers.js";
import { createDocumentBundle } from "./documentBundle.js";
import { qredPayloadFromScanResult } from "./qr/qrPayload.js";
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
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

it.each([4, 9, 11, 12, 15, 16, 64, 128, 255])("rejects unsupported or inconsistent flags %i", flags => {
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

describe("signed public key locator", () => {
  const issuerDid = "did:web:records.example#one";
  const options = { ...keys, content: "Fictional record", timestamp: metadata.timestamp, encodingStrategy: "plaintext" };

  it.each([issuerDid, "github:Example-1", "gitlab:Example_2"])("binds %s and its presence to the signed message", async issuerDid => {
    const plain = await createQRedSeals(options);
    const signed = await createQRedSeals({ ...options, issuerDid });
    const bytes = qrPayloadBytes(signed.seals[0]);
    expect(bytes.length - qrPayloadBytes(plain.seals[0]).length).toBe(1 + issuerDid.length);
    expect(bytes[4]).toBe(32);
    expect(bytes[21]).toBe(issuerDid.length - 1);
    expect(strictUtf8.decode(bytes.slice(22, 22 + issuerDid.length))).toBe(issuerDid);
    expect(decodeEnvelope(bytes).issuer_did).toBe(issuerDid);
    expect((await verifyQRedSeals(signed.seals, keys.publicKey)).status).toBe("VALID");

    // Even another well-formed destination cannot replace a signer's choice.
    const changed = bytes.slice();
    changed[22 + issuerDid.length - 1] = "x".charCodeAt(0);
    const stripped = concatenate([bytes.slice(0, 21), bytes.slice(22 + issuerDid.length)]);
    stripped[4] = 0;
    for (const altered of [changed, stripped]) {
      expect(await verifyQRedSeals([sealString(altered)], keys.publicKey)).toMatchObject({
        status: "INVALID", metadata_authenticated: false,
      });
    }
  });

  it("limits account identifiers to native Ed25519 at creation, encoding and decoding", async () => {
    const account = "gitlab:" + "a".repeat(249);
    const signed = await createQRedSeals({ ...options, issuerDid: account });
    const bytes = qrPayloadBytes(signed.seals[0]);
    expect(bytes[21]).toBe(255);
    expect(decodeEnvelope(bytes).issuer_did).toBe(account);
    for (const version of ["4", "6", "7"]) {
      expect(() => encodeMetadata({ ...metadata, version, issuer_did: account })).toThrow(/identifier/);
      if (version === "4") continue;
      const algorithm = version === "6" ? "ML-DSA-65" : "ML-DSA-44";
      const pair = await generateSigningKeyPair(algorithm);
      await expect(createQRedSeals({ ...options, ...pair, issuerDid: account })).rejects.toThrow(/identifier/);
      // Provide a full-size envelope so a truncated signature cannot mask acceptance of an SSH account.
      const other = concatenate([bytes, new Uint8Array(3500)]);
      other[3] = version.charCodeAt(0);
      expect(() => decodeEnvelope(other)).toThrow(/identifier/);
    }
    bytes[22 + 7] = "/".charCodeAt(0);
    expect(() => decodeEnvelope(bytes)).toThrow(/identifier/);
  });

  it("rejects malformed and oversized identifiers and never accepts them on account seals", async () => {
    const longest = "did:web:issuer.example:" + ["a".repeat(64), "a".repeat(64), "a".repeat(64), "a".repeat(38)].join(":");
    expect(longest).toHaveLength(256);
    const { seals } = await createQRedSeals({ ...options, issuerDid: longest });
    const bytes = qrPayloadBytes(seals[0]);
    expect(bytes[21]).toBe(255);
    expect(decodeEnvelope(bytes).issuer_did).toBe(longest);
    for (const invalid of ["https://example.org", issuerDid + "#two", longest + "a", "did:web:localhost"]) {
      await expect(createQRedSeals({ ...options, issuerDid: invalid })).rejects.toThrow(/identifier/i);
    }
    expect(() => encodeMetadata({ ...metadata, version: "4", issuer_did: issuerDid })).toThrow();
    bytes[3] = "4".charCodeAt(0);
    expect(() => decodeEnvelope(bytes)).toThrow(/flags/);
    bytes[3] = "3".charCodeAt(0);
    bytes[21] = 0;
    expect(() => decodeEnvelope(bytes)).toThrow(/identifier/i);
  });

  it("preserves and verifies signed identifiers offline even for unsupported DID methods", async () => {
    const future = "did:future:records:1a#signing";
    expect(planLookup(future)).toBeNull();
    await expect(createQRedSeals({ ...options, issuerDid: future })).rejects.toThrow(/identifier/i);

    // A different writer can sign an identifier outside our current provider list.
    const header = { ...metadata, version: "3", key_id: await computeKeyId(keys.publicKey), issuer_did: future };
    const body = utf8.encode(options.content);
    const signature = await signLocal(sealSignatureMessage(header, body), decodeSigningKey(keys.privateKey, "private"), "3");
    const bytes = encodeEnvelope(header, signature, body, "plaintext");
    const parsed = decodeEnvelope(bytes);
    expect(parsed.issuer_did).toBe(future);
    expect(encodeEnvelope(parsed, parsed.signature, parsed.data, parsed.encoding)).toEqual(bytes);
    const seals = [sealString(bytes)];
    expect(await verifyQRedSeals(seals)).toMatchObject({ status: "UNVERIFIED", issuer_did: future });
    expect(await verifyQRedSeals(seals, keys.publicKey)).toMatchObject({
      status: "VALID", issuer_did: future, metadata_authenticated: true, content: options.content,
    });
  });

  it("rejects ambiguous identifiers on the wire independent of the available providers", () => {
    const base = encodeEnvelope(metadata, new Uint8Array(64), utf8.encode("A"), "plaintext");
    base[4] |= 0x20;
    for (const id of ["did::one", "did:Web:one", "did:web::one", "did:web:one:", "did:web:..", "did:web:one/evil",
      "did:web:o%23ne", "did:web:a?b", "did:web:a@b", "did:web:a#b#c", "did:web:a#", "did:web:a#" + "b".repeat(65),
      "did:web:a\n", "did:web:a\0", "did:web:é", " did:web:a"]) {
      const bytes = utf8.encode(id);
      const record = concatenate([base.slice(0, 21), Uint8Array.of(bytes.length - 1), bytes, base.slice(21)]);
      expect(() => decodeEnvelope(record), id).toThrow(/identifier/i);
      expect(() => encodeMetadata({ ...metadata, issuer_did: id }), id).toThrow(/identifier/i);
    }
    expect(() => encodeMetadata({ ...metadata, issuer_did: "did:future:" + "a".repeat(246) })).toThrow(/identifier/i);
  });

  it("retains the same issuer across multipart ML-DSA-65 pages and the signed page bundle", async () => {
    const pair = await generateSigningKeyPair("ML-DSA-65");
    const did = "did:cheqd:mainnet:194f52e8-5e1b-49f0-b396-3b0bddbd5304#key-1";
    const page = (pageNumber, issuerDid) => createQRedSeals({ ...options, ...pair, issuerDid,
      pageContext: { pageNumber, pageCount: 2, documentRoot: "f1".repeat(32) } });
    const first = await page(1, did);
    expect(first.seals.length).toBeGreaterThan(1);
    const bundle = await createDocumentBundle([first, await page(2, did)]);
    const { pages } = await verifyQRedSeals(bundle.seals, pair.publicKey);
    expect(pages.map(p => [p.status, p.issuer_did])).toEqual([["VALID", did], ["VALID", did]]);
    await expect(createDocumentBundle([first, await page(2, issuerDid)])).rejects.toThrow(/signing version/);
  });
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

it("fits 545 bytes in a single compact QRS7 and keeps the full signature when byte 546 requires two codes", async () => {
  const pair = await generateSigningKeyPair("ML-DSA-44");
  const options = { ...pair, content: "x".repeat(545), encodingStrategy: "plaintext", pageContext: { pageNumber: 1, pageCount: 1 } };
  const single = await createQRedSeals(options);
  const [seal] = single.seals;
  const bytes = qrPayloadBytes(seal);
  expect(single).toMatchObject({ version: "7", total_seals: 1, payload_bytes: 2953 });
  expect(single.document_id).toBe("H-" + createHash("sha256").update(decodeEnvelope(bytes).signature).digest("hex"));
  expect(await verifyQRedSeals([seal], pair.publicKey)).toMatchObject({ status: "VALID", content: options.content });
  const changed = bytes.slice();
  changed[21 + compactSignatureBytes("7")] ^= 1;
  expect(await verifyQRedSeals([seal, sealString(changed)], pair.publicKey)).toMatchObject({ status: "INVALID", error_message: "Conflicting duplicate chunk" });

  const content = options.content + "y";
  const multi = await createQRedSeals({ ...options, content });
  expect(multi).toMatchObject({ version: "7", total_seals: 2, payload_bytes: 2954 + 80 });
  for (const part of multi.seals) expect(strictUtf8.decode(qrPayloadBytes(part).slice(0, 4))).toBe("QRC7");
  expect(await verifyQRedSeals(multi.seals.slice(1), pair.publicKey)).toMatchObject({ status: "INCOMPLETE" });
  expect(await verifyQRedSeals(multi.seals.map(sealSheetString).reverse(), pair.publicKey)).toMatchObject({
    status: "VALID", algorithm: "ML-DSA-44", content, seal_sheet: true,
  });
});

describe.each([
  ["6", "ML-DSA-65", 3309, 2],
  ["7", "ML-DSA-44", 2420, 1],
])("QRS%s local signatures", (version, algorithm, signatureLength, count) => {
  const content = "Fictional delivery year 2037";
  const options = { content, timestamp: metadata.timestamp, encodingStrategy: "plaintext" };
  const assemble = seals => seals.length === 1 ? qrPayloadBytes(seals[0]) : concatenate(seals.map(seal => decodeSeal(seal).data));

  // Every valid hint set fits today. Simulate a packer declining the
  // signature so this test exercises the automatic full-size path.
  it("retains the signer's exact bytes and sizes the chunks from the fallback record", async () => {
    const pair = await generateSigningKeyPair(algorithm);
    const limit = version === "6" ? 2496 : 512;
    const page = { ...options, ...pair, pageContext: { pageNumber: 1, pageCount: 1 }, content: "x".repeat(limit + 1) };
    const compact = await createQRedSeals(page);
    expect(compact.seals).toHaveLength(count);
    const pack = vi.spyOn(hintCodec, "packSignatureHints").mockReturnValue(null);
    try {
      const raw = await createQRedSeals(page);
      expect(raw.seals).toHaveLength(count + 1);
      const bytes = assemble(raw.seals);
      expect(bytes[4]).toBe(2);
      expect(bytes).toHaveLength(21 + signatureLength + page.content.length);
      expect(Buffer.from(bytes.slice(21, 21 + signatureLength)).toString("base64url")).toBe(JSON.parse(raw.payload_json).signature);
      expect(await verifyQRedSeals(raw.seals.toReversed(), pair.publicKey))
        .toMatchObject({ status: "VALID", signature_valid: true, content: page.content });
      expect(await verifyQRedSeals(raw.seals.slice(1), pair.publicKey)).toMatchObject({ status: "INCOMPLETE" });
      await expect(createQRedSeals({ ...page, maxPageSeals: count })).rejects.toThrow(/QR limit/);
      expect(await verifyQRedSeals(compact.seals, pair.publicKey)).toMatchObject({ status: "VALID" });
    } finally {
      pack.mockRestore();
    }
  });

  it("verifies independently with OpenSSL and round-trips both QR byte and text inputs", async () => {
    const pair = await generateSigningKeyPair(algorithm);
    const result = await createQRedSeals({ ...options, privateKey: pair.privateKey });
    expect(result).toMatchObject({ version, algorithm, total_seals: count });
    const record = assemble(result.seals);
    expect(strictUtf8.decode(record.slice(0, 4))).toBe(`QRS${version}`);
    const pub = pair.publicKey.split(":")[1];
    const key = createPublicKey({ key: { kty: "AKP", alg: algorithm, pub }, format: "jwk" });
    const parsed = decodeEnvelope(record);
    expect(record[4]).toBe(0x40);
    expect(record.length).toBe(21 + compactSignatureBytes(version) + utf8.encode(content).length);
    expect(parsed.signature).toHaveLength(signatureLength);
    expect(Buffer.from(parsed.signature).toString("base64url")).toBe(JSON.parse(result.payload_json).signature);
    const signedHeader = record.slice(4, 21);
    signedHeader[0] &= ~0x40;
    const message = concatenate([utf8.encode(`QRed signed document v${version}\0`), signedHeader, utf8.encode(content)]);
    expect(verifyNode(null, message, key, parsed.signature)).toBe(true);
    const legacy = encodeEnvelope(parsed, parsed.signature, parsed.data, parsed.encoding, { compactSignature: false });
    expect(legacy[4]).toBe(0);
    expect(legacy.length - record.length).toBe(signatureLength - compactSignatureBytes(version));
    expect(decodeEnvelope(legacy).signature).toEqual(parsed.signature);
    const oldSeals = legacy.length <= 2953 ? [sealString(legacy)] : await (async () => {
      const digest = await sha256(legacy);
      return [legacy.slice(0, 1700), legacy.slice(1700)].map((part, index) =>
        sealString(encodeChunk(digest, index, 2, part, version)));
    })();
    expect(await verifyQRedSeals(oldSeals, pair.publicKey)).toMatchObject({ status: "VALID", content, signature_valid: true });
    const invalid = record.slice();
    invalid.fill(255, 21 + (version === "6" ? 3248 : 2336), 21 + compactSignatureBytes(version));
    expect(() => decodeEnvelope(invalid)).toThrow(/hint rank/);
    // Enough bytes for a raw signature must never cause a second interpretation.
    const mislabeled = legacy.slice();
    mislabeled[4] |= 0x40;
    mislabeled.fill(255, 21 + (version === "6" ? 3248 : 2336), 21 + compactSignatureBytes(version));
    expect(() => decodeEnvelope(mislabeled)).toThrow(/hint rank/);
    for (const seal of result.seals) {
      expect(seal).toContain(`#QRED${version}:`);
      expect(qredPayloadFromScanResult({ binaryData: qrPayloadBytes(seal) })).toBe(seal);
      expect(qredPayloadFromScanResult({ data: seal })).toBe(seal);
      expect(decodeSeal(seal.replace(`QRED${version}:`, "QRED3:"))).toBeNull();
    }
    const reversed = result.seals.map(sealSheetString).reverse();
    expect(await verifyQRedSeals(reversed, pair.publicKey)).toMatchObject({
      status: "VALID", signature_valid: true, metadata_authenticated: true, content, algorithm,
    });
    if (count > 1) expect(await verifyQRedSeals(reversed.slice(1), pair.publicKey)).toMatchObject({ status: "INCOMPLETE" });
    expect(await verifyQRedSeals(reversed)).toMatchObject({ status: "UNVERIFIED", signature_valid: false });
    for (const wrong of [keys.publicKey, (await generateSigningKeyPair("ML-DSA-44")).publicKey, (await generateSigningKeyPair("ML-DSA-65")).publicKey]) {
      expect(await verifyQRedSeals(reversed, wrong)).toMatchObject({ status: "INVALID", signature_valid: false });
    }
  });

  it("rejects changed year, timestamp, page, signature and version even with a fresh transport digest", async () => {
    const pair = await generateSigningKeyPair(algorithm);
    const { seals } = await createQRedSeals({ ...options, ...pair,
      pageContext: { pageNumber: 1, pageCount: 2, documentRoot: "11".repeat(32) } });
    const record = assemble(seals);
    // Rebuild the unsigned outer digest so this exercises signature verification.
    async function repack(bytes, carrier = version) {
      const digest = await sha256(bytes);
      return [bytes.slice(0, 1700), bytes.slice(1700)].map((part, index) =>
        sealString(encodeChunk(digest, index, 2, part, carrier)));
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
    expect(() => decodeEnvelope(record.slice(0, 57 + compactSignatureBytes(version)))).toThrow(/truncated/i);
    expect(() => encodeEnvelope({ ...metadata, version }, new Uint8Array(64), utf8.encode(content), "plaintext")).toThrow();
    expect(() => encodeEnvelope({ ...metadata, version: "3", algorithm }, new Uint8Array(64), utf8.encode(content), "plaintext")).toThrow();
  });

  it("preserves page signatures in compressed document bundles and separates demo trust", async () => {
    const pair = await generateSigningKeyPair(algorithm);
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
      expect(page).toMatchObject({ version, signature_valid: true, content: content.repeat(80) });
      expect(page.record_id).toBe((await verifyQRedSeals(pages[i].seals, pair.publicKey)).record_id);
      expect(page.document_id).toMatch(/^H-[a-f0-9]{64}$/);
    }
  });
});

describe.each([
  ["6", 3248, 55, 6, 43],
  ["7", 2336, 80, 4, 51],
])("lossless compact hints v%s", (version, prefix, maxWeight, polynomials, packedBytes) => {
  function signatureFor(positions) {
    const signature = new Uint8Array(prefix + maxWeight + polynomials);
    signature.fill(0xa7, 0, prefix);
    let j = 0;
    for (let poly = 0; poly < polynomials; poly++) {
      while (j < positions.length && positions[j] < (poly + 1) * 256) {
        signature[prefix + j] = positions[j] % 256;
        j++;
      }
      signature[prefix + maxWeight + poly] = j;
    }
    return signature;
  }

  it("round-trips every hint weight, including maximum positions and empty hints", () => {
    for (let weight = 0; weight <= maxWeight; weight++) {
      for (const positions of [
        Array.from({ length: weight }, (_, i) => i),
        Array.from({ length: weight }, (_, i) => polynomials * 256 - weight + i),
        Array.from({ length: weight }, (_, i) => i * 17 % (polynomials * 256)).sort((a, b) => a - b),
      ]) {
        const raw = signatureFor(positions);
        const packed = packSignatureHints(raw, version);
        expect(packed).toHaveLength(prefix + packedBytes);
        expect(packed.slice(0, prefix)).toEqual(raw.slice(0, prefix));
        expect(unpackSignatureHints(packed, version)).toEqual(raw);
      }
    }
  });

  it("rejects malformed counts, duplicate positions, nonzero padding and out-of-range ranks", () => {
    const invalidCount = signatureFor([]);
    invalidCount[prefix + maxWeight] = maxWeight + 1;
    const duplicate = signatureFor([1, 2]);
    duplicate[prefix + 1] = 1;
    const padding = signatureFor([]);
    padding[prefix] = 1;
    for (const invalid of [invalidCount, duplicate, padding]) {
      expect(() => packSignatureHints(invalid, version)).toThrow(/hint/);
      expect(() => encodeEnvelope({ ...metadata, version }, invalid, utf8.encode("x"), "plaintext")).toThrow(/hint/);
    }
    const packed = packSignatureHints(signatureFor([]), version);
    expect(() => unpackSignatureHints(packed.slice(0, -1), version)).toThrow(/length/);
    packed.fill(255, prefix);
    expect(() => unpackSignatureHints(packed, version)).toThrow(/rank/);
  });
});

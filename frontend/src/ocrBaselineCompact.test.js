import { createHash } from "node:crypto";
import { signAsync } from "@noble/ed25519";
import { expect, it } from "vitest";
import { attestationMessage, pageCommitment } from "./attestation.js";
import { createDocumentBundle } from "./documentBundle.js";
import { verifySealCollection } from "./sealCollection.js";
import { encodeOcrBaseline, decodeOcrBaseline } from "./ocrBaseline.js";
import { encodeCompactOcrBaseline, decodeCompactOcrBaseline } from "./ocrBaselineCompact.js";
import { decodePageEvidence, encodePageEvidence } from "./pageEvidence.js";
import { encodedBodyLength, planPageEvidence } from "./pdf/pageEvidencePlan.js";
import { computeKeyId, createQRedSeals } from "./qredSealer.js";
import { verifyQRedSeals, decodeSeal } from "./qredVerifier.js";
import { decodeBase64Url, encodeBase64Url, encodeEnvelope, sealString } from "./sealFormat.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
// Fixed SHA-256 of fictional test pixels; do not use an unrealistically compressible digest.
const hash = "05f4753643e29a6d0761966ea1cc332b417066b7738d9732933d65be07689f42";
const lines = [{ x: .2, y: .55, width: .5, height: .1 }];
const base = {
  text: "FICTIONAL RECORD 2037",
  width: 612, height: 792, layout: { mode: 3, lines },
  ocrReadings: [{ line: 0, observed: "FICTIONAL REC0RD 2037" }],
};
const observation = i => ({
  line: 0, text: "word" + i, confidence: 54 + i % 40,
  bbox: {
    x0: 320 + i % 12 * 20, y0: 930 + Math.floor(i / 12) * 20,
    x1: 330 + i % 12 * 20, y1: 940 + Math.floor(i / 12) * 20,
  }, inkHash: hash,
});
const baseline = (n = 24) => ({
  profile: 1, width: 1224, height: 1584, words: Array.from({ length: n }, (_, i) => observation(i)),
});
const fakeImage = { width: 1, height: 1, data: Uint8ClampedArray.of(255, 255, 255, 255) };

it("round-trips v3 observations losslessly and still reads and re-encodes v1/v2", () => {
  const source = baseline();
  const version1 = encodePageEvidence({ text: "UNMODIFIED", width: 612, height: 792 });
  const version2 = encodePageEvidence({ ...base, ocrBaseline: source });
  const version3 = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  expect([version1[0], version2[0], version3[0]]).toEqual([1, 2, 3]);
  expect(decodePageEvidence(version1).text).toBe("UNMODIFIED");
  expect(encodePageEvidence(decodePageEvidence(version2))).toEqual(version2);
  const decoded = decodePageEvidence(version3);
  expect(decoded).toMatchObject({ ocrBaseline: source, ocrReadings: base.ocrReadings, ocrBaselineEncoding: 3 });
  expect(encodePageEvidence(decoded)).toEqual(version3);
  expect(version3.length).toBeLessThan(version2.length);
});

// One original observation per exact footprint. Distinct occurrences of
// the same text are retained; geometry and order, never a word set, matter.
it.each([
  ["v2", encodeOcrBaseline, decodeOcrBaseline],
  ["v3", encodeCompactOcrBaseline, decodeCompactOcrBaseline],
])("retains repeated OCR text and witnesses at distinct footprints in their original order (%s)", (_version, encode, decode) => {
  const words = [2, 0, 1].map(i => ({
    ...observation(i), text: "REPEATED", confidence: 57,
  }));
  const source = { ...baseline(3), words };
  expect(decode(encode(source, 1), 1)).toEqual(source);
});

// Signed bytes must have one unique representation: reject unused, reordered
// or duplicate dictionary entries (also tested below) and noncanonical location modes.
it("accepts a canonical compact record but rejects alternate encodings of the same observations", () => {
  // Independent small wire fixture: profile, raster dimensions, observation
  // count, witness count; each record uses a signed row reference, absolute
  // position, size, confidence, one ASCII byte, and witness index.
  const header = [1, 20, 20, 2, 2];
  const hashA = Array(32).fill(0x12), hashB = Array(32).fill(0x34);
  const first = [2, 1, 1, 2, 2, 60, 1, 65, 0];
  const second = [2, 5, 5, 2, 2, 60, 1, 66, 1];
  const wire = (hashes, a, b) => Uint8Array.from([...header, ...hashes, ...a, ...b]);
  const canonical = wire([...hashA, ...hashB], first, second);
  const source = {
    profile: 1, width: 20, height: 20, words: [
      { line: 0, text: "A", confidence: 60, bbox: { x0: 1, y0: 1, x1: 3, y1: 3 }, inkHash: "12".repeat(32) },
      { line: 0, text: "B", confidence: 60, bbox: { x0: 5, y0: 5, x1: 7, y1: 7 }, inkHash: "34".repeat(32) },
    ],
  };
  expect(decodeCompactOcrBaseline(canonical, 1)).toEqual(source);
  expect(encodeCompactOcrBaseline(source, 1)).toEqual(canonical);

  const index = (word, value) => [...word.slice(0, -1), value];
  // Both observations still resolve to their original hashes, but the
  // dictionary no longer follows first-use order.
  const reordered = wire([...hashB, ...hashA], index(first, 1), index(second, 0));
  // A redundant dictionary entry is not a second valid representation.
  const unused = wire([...hashA, ...hashB], first, index(second, 0));
  const shared = { ...source, words: [source.words[0], { ...source.words[1], inkHash: source.words[0].inkHash }] };
  expect(decodeCompactOcrBaseline(encodeCompactOcrBaseline(shared, 1), 1)).toEqual(shared);
  // Relative (+4,+4) is representable but costs the same as absolute (5,5).
  // The encoder requires an actual saving before using relative positions.
  const tiedRelative = wire([...hashA, ...hashB], first, [3, 8, 8, ...second.slice(3)]);
  for (const invalid of [reordered, unused, tiedRelative]) {
    expect(() => decodeCompactOcrBaseline(invalid, 1)).toThrow(/Invalid compact source OCR baseline/);
  }
  // Changing a word or its witness does not make an identical footprint a
  // distinct original observation. Reject it on input, not just on encoding.
  const duplicateFootprint = wire([...hashA, ...hashB], first, [2, 1, 1, ...second.slice(3)]);
  expect(() => decodeCompactOcrBaseline(duplicateFootprint, 1)).toThrow(/Invalid source OCR baseline/);
});

it("chooses the wire format with the fewest actual compressed bytes", async () => {
  const source = baseline();
  const v2 = encodePageEvidence({ ...base, ocrBaseline: source });
  const v3 = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  const v2Size = await encodedBodyLength(v2);
  const v3Size = await encodedBodyLength(v3);
  const result = await planPageEvidence({ ...base, lines, image: fakeImage, ocrBaseline: source });
  expect(result.pageEvidence).toBeDefined();
  // The planner can subsequently use spare capacity for optional visual tiles.
  // The wire version must be the smaller *required* compressed OCR record.
  expect(v3Size).toBeLessThan(v2Size);
  expect(result.pageEvidence[0]).toBe(v3Size < v2Size ? 3 : 2);
  expect(decodePageEvidence(result.pageEvidence).ocrBaseline).toEqual(source);
  // This is a fictional test record, never customer document content.
  console.log("OCR_BASELINE_WIRE_SIZES", JSON.stringify({
    observations: source.words.length, witnesses: 1,
    raw: { v2: v2.length, v3: v3.length },
    encoded: { v2: v2Size, v3: v3Size },
    selected: result.pageEvidence[0],
  }));
});

it.each([1, 2])("keeps v2 when the dictionary cannot save compressed bytes for %i words", async count => {
  // zlib already compresses repeated SHA-256 values. With two words the
  // dictionary shrinks the raw record but costs more after compression.
  const source = baseline(count);
  const v2 = encodePageEvidence({ ...base, ocrBaseline: source });
  const v3 = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  const v2Size = await encodedBodyLength(v2);
  const v3Size = await encodedBodyLength(v3);
  if (count === 1) expect(v3.length).toBeGreaterThan(v2.length);
  else expect(v3.length).toBeLessThan(v2.length);
  expect(v2Size).toBeLessThanOrEqual(v3Size);
  const result = await planPageEvidence({ ...base, lines, image: fakeImage, ocrBaseline: source });
  expect(result.pageEvidence[0]).toBe(2);
});

it("rejects malformed, noncanonical and overlarge compact records", () => {
  const section = encodeCompactOcrBaseline(baseline(2), 1);
  expect(decodeCompactOcrBaseline(section, 1)).toEqual(baseline(2));
  const altered = i => {
    const bytes = section.slice();
    bytes[i] = 0;
    return bytes;
  };
  // The header is profile, 2-byte width, 2-byte height, count, hash count.
  expect(() => decodeCompactOcrBaseline(altered(0), 1)).toThrow();
  expect(() => decodeCompactOcrBaseline(altered(6), 1)).toThrow();
  expect(() => decodeCompactOcrBaseline(section.subarray(0, section.length - 1), 1)).toThrow();
  expect(() => decodeCompactOcrBaseline(Uint8Array.from([...section, 0]), 1)).toThrow();
  expect(() => decodeCompactOcrBaseline(new Uint8Array(16385), 1)).toThrow(RangeError);
  const duplicate = { ...baseline(2), words: [observation(0), { ...observation(0), text: "other" }] };
  expect(() => encodeCompactOcrBaseline(duplicate, 1)).toThrow();
  expect(() => encodeCompactOcrBaseline({ ...baseline(2), words: [{ ...observation(0), confidence: 101 }] }, 1)).toThrow();
});

it("authenticates all compact baseline fields, rejecting modified data under the old signature", async () => {
  const source = baseline(12);
  const content = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  const id = await computeKeyId(publicKey);
  const { seals } = await createQRedSeals({
    content: base.text, pageEvidence: content, privateKey, publicKey,
    timestamp: "2026-10-23T12:00:00.000Z", encodingStrategy: "plaintext",
    pageContext: { pageNumber: 1, pageCount: 1 },
  });
  const first = await verifyQRedSeals(seals, publicKey, { [id]: publicKey });
  expect(first).toMatchObject({ status: "VALID", evidence: { ocrBaseline: source } });
  const old = decodeSeal(seals[0]);
  const mutations = [
    { ...observation(0), confidence: 23 },
    { ...observation(0), inkHash: "cd".repeat(32) },
    { ...observation(0), bbox: { ...observation(0).bbox, x0: 319 } },
    { ...observation(0), text: "wordZ" },
  ];
  for (const mutated of mutations) {
    const changed = encodePageEvidence({ ...base, ocrBaselineEncoding: 3,
      ocrBaseline: { ...source, words: [mutated, ...source.words.slice(1)] } });
    const forged = sealString(encodeEnvelope(old, old.signature, changed, "plaintext"));
    expect((await verifyQRedSeals([forged], publicKey, { [id]: publicKey })).status).toBe("INVALID");
  }
});


it("authenticates compact-v3 OCR evidence through account-backed QRS4 signing", async () => {
  const source = baseline(24);
  const pageEvidence = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  const key_id = await computeKeyId(publicKey);
  const timestamp = "2026-12-04T12:00:00.000Z";
  const identity = {
    provider: "google", name_source: "google",
    email: "fictional@example.test", name: "Fictional Issuer", subject: "test-issuer",
  };
  const metadata = {
    version: "4", pdf: true, page_evidence: true, page_number: 1, page_count: 1,
    key_id, timestamp, identity,
  };
  const signature = encodeBase64Url(await signAsync(
    attestationMessage(metadata, await pageCommitment(metadata, pageEvidence)),
    decodeBase64Url(privateKey),
  ));
  const seals = (await createQRedSeals({
    content: base.text, pageEvidence, pageContext: { pageNumber: 1, pageCount: 1 },
    attestation: { ...metadata, public_key: publicKey, signature }, encodingStrategy: "plaintext",
  })).seals;
  const authorities = { [key_id]: publicKey };
  const verified = await verifyQRedSeals(seals, "", authorities);
  expect(verified).toMatchObject({
    status: "VALID", signature_valid: true, metadata_authenticated: true,
    identity_authenticated: true, identity,
    evidence: { ocrBaseline: source, ocrBaselineEncoding: 3 },
  });
  expect(seals).toHaveLength(1);
  const original = decodeSeal(seals[0]);
  const tamperedBaseline = {
    ...source,
    words: [{ ...source.words[0], text: "other-word" }, ...source.words.slice(1)],
  };
  const altered = encodePageEvidence({ ...base, ocrBaseline: tamperedBaseline, ocrBaselineEncoding: 3 });
  const forged = sealString(encodeEnvelope(original, original.signature, altered, "plaintext"));
  expect(await verifyQRedSeals([forged], "", authorities)).toMatchObject({
    status: "INVALID", signature_valid: false, identity_authenticated: false,
  });
});

function fictionalNoise(length, initial) {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let state = initial;
  return Array.from({ length }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return alphabet[(state >>> 0) % alphabet.length];
  }).join("");
}

it("recovers every signed compact-v3 page from a multipart appended document bundle", async () => {
  const source = baseline(24), count = 2, root = "cb".repeat(32);
  const records = [];
  for (let index = 0; index < count; index++) {
    const text = "FICTIONAL BUNDLE PAGE " + (index + 1) + " " + fictionalNoise(4200, index + 13);
    const pageEvidence = encodePageEvidence({
      ...base, text, ocrReadings: [], ocrBaseline: source, ocrBaselineEncoding: 3,
    });
    records.push(await createQRedSeals({
      content: text, pageEvidence, privateKey, publicKey,
      timestamp: "2026-12-04T12:00:00.000Z",
      pageContext: { pageNumber: index + 1, pageCount: count, documentRoot: root },
    }));
  }
  const bundle = await createDocumentBundle(records);
  expect(bundle.seals.length).toBeGreaterThan(1);
  const recovered = await verifyQRedSeals([...bundle.seals].reverse(), publicKey);
  expect(recovered.status).toBe("VALID");
  expect(recovered.document_bundle).toBe(true);
  expect(recovered.pages.map(page => page.page_number)).toEqual([1, 2]);
  for (const [index, page] of recovered.pages.entries()) {
    const direct = await verifyQRedSeals(records[index].seals, publicKey);
    expect(page).toMatchObject({
      status: "VALID", signature_valid: true, metadata_authenticated: true,
      page_number: index + 1, page_count: count,
      page_hash: direct.page_hash,
      evidence: { ocrBaseline: source, ocrBaselineEncoding: 3 },
    });
    expect(page.document_root).toBe(direct.document_root);
  }
  const collected = await verifySealCollection([...bundle.seals].reverse(), publicKey);
  expect(collected.map(page => page.status)).toEqual(["VALID", "VALID"]);
  expect((await verifyQRedSeals(bundle.seals.slice(1), publicKey)).status).toBe("INCOMPLETE");
});

it("round-trips negative position deltas, retaining exact original boxes", () => {
  const words = [
    { ...observation(0), bbox: { x0: 900, y0: 900, x1: 911, y1: 912 } },
    { ...observation(1), bbox: { x0: 898, y0: 897, x1: 909, y1: 909 } },
  ];
  const source = { ...baseline(2), words };
  const bytes = encodeCompactOcrBaseline(source, 1);
  expect(decodeCompactOcrBaseline(bytes, 1)).toEqual(source);
  let position = 1;
  const readUint = () => {
    let number = 0, multiplier = 1, next;
    do {
      next = bytes[position++];
      number += (next & 127) * multiplier;
      multiplier *= 128;
    } while (next & 128);
    return number;
  };
  for (let i = 0; i < 4; i++) readUint();
  position += 32; // one full shared SHA-256 witness
  const readWord = () => {
    const locationCode = readUint(), x = readUint(), y = readUint();
    readUint(); readUint(); // width and height
    position++; // original confidence byte
    const textLength = readUint();
    position += textLength; // original UTF-8 text, after its length prefix
    readUint(); // shared witness index
    return { locationCode, x, y };
  };
  readWord();
  const second = readWord();
  expect(second.locationCode & 1).toBe(1);
  expect([second.x, second.y]).toEqual([3, 5]); // Zigzag(-2), Zigzag(-3)
  expect(position).toBe(bytes.length);
});

it("rejects out-of-range, duplicate, and noncanonical shared-witness references", () => {
  const source = {
    ...baseline(2),
    words: [
      observation(0),
      { ...observation(1), inkHash: createHash("sha256").update("another fictional image region").digest("hex") },
    ],
  };
  const bytes = encodeCompactOcrBaseline(source, 1);
  expect(decodeCompactOcrBaseline(bytes, 1)).toEqual(source);
  const invalidIndex = bytes.slice();
  invalidIndex[invalidIndex.length - 1] = 2;
  expect(() => decodeCompactOcrBaseline(invalidIndex, 1)).toThrow();
  const noncanonicalIndex = Uint8Array.from([...bytes.subarray(0, bytes.length - 1), 0x81, 0x00]);
  expect(() => decodeCompactOcrBaseline(noncanonicalIndex, 1)).toThrow();
  // The two distinct SHA-256 values occupy offsets 7..38 and 39..70.
  const duplicateWitness = bytes.slice();
  duplicateWitness.set(duplicateWitness.subarray(7, 39), 39);
  expect(() => decodeCompactOcrBaseline(duplicateWitness, 1)).toThrow();
});

it("never increases encoded cost for unrelated high-entropy OCR witnesses", async () => {
  const source = {
    ...baseline(7),
    words: Array.from({ length: 7 }, (_, index) => ({
      ...observation(index),
      bbox: { x0: 12 + index * 12, y0: 40, x1: 18 + index * 12, y1: 47 },
      inkHash: createHash("sha256").update("independent fictional pixels " + index).digest("hex"),
    })),
  };
  const original = encodePageEvidence({ ...base, ocrBaseline: source });
  const compact = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  const oldSize = await encodedBodyLength(original);
  const newSize = await encodedBodyLength(compact);
  const result = await planPageEvidence({ ...base, lines, image: fakeImage, ocrBaseline: source });
  expect(result.pageEvidence[0]).toBe(newSize < oldSize ? 3 : 2);
  expect(decodePageEvidence(result.pageEvidence).ocrBaseline).toEqual(source);
  console.log("OCR_UNIQUE_WITNESSES", JSON.stringify({
    count: source.words.length, v2: oldSize, v3: newSize,
    selected: result.pageEvidence[0],
  }));
});

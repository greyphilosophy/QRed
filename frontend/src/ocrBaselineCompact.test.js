import { expect, it } from "vitest";
import { encodeCompactOcrBaseline, decodeCompactOcrBaseline } from "./ocrBaselineCompact.js";
import { decodePageEvidence, encodePageEvidence } from "./pageEvidence.js";
import { encodedBodyLength, planPageEvidence } from "./pdf/pageEvidencePlan.js";
import { computeKeyId, createQRedSeals } from "./qredSealer.js";
import { verifyQRedSeals, decodeSeal } from "./qredVerifier.js";
import { encodeEnvelope, sealString } from "./sealFormat.js";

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

it("keeps v2 when the extra dictionary cannot actually save bytes", async () => {
  const source = baseline(1);
  const v2 = encodePageEvidence({ ...base, ocrBaseline: source });
  const v3 = encodePageEvidence({ ...base, ocrBaseline: source, ocrBaselineEncoding: 3 });
  const v2Size = await encodedBodyLength(v2);
  const v3Size = await encodedBodyLength(v3);
  expect(v3.length).toBeGreaterThan(v2.length);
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

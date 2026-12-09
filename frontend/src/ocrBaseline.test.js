import { signAsync } from "@noble/ed25519";
import { expect, it, vi } from "vitest";
import { attestationMessage, pageCommitment } from "./attestation.js";
import { decodeOcrBaseline, encodeOcrBaseline, MAX_OCR_BASELINE_BYTES } from "./ocrBaseline.js";
import { decodePageEvidence, encodePageEvidence, PageEvidenceSizeError } from "./pageEvidence.js";
import { planFooterLayout } from "./pdf/qrLayout.js";
import { planPageEvidence } from "./pdf/pageEvidencePlan.js";
import { computeKeyId, createQRedSeals } from "./qredSealer.js";
import { decodeSeal, verifyQRedSeals } from "./qredVerifier.js";
import { concatenate, decodeBase64Url, encodeBase64Url, encodeEnvelope, MAX_SEAL_TEXT_BYTES, sealString } from "./sealFormat.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const stamp = "2026-10-23T12:00:00.000Z";
const record = { text: "A", width: 60, height: 80,
  layout: { mode: 3, lines: [{ x: 0, y: 0, width: 1, height: .5 }] },
  ocrReadings: [{ line: 0, observed: "B" }] };
const observation = { line: 0, text: "B", confidence: 57,
  bbox: { x0: 9, y0: 12, x1: 16, y1: 23 }, inkHash: "ab".repeat(32) };
const baseline = { profile: 1, width: 120, height: 160, words: [observation,
  { line: null, text: "?", confidence: 0, bbox: { x0: 9, y0: 90, x1: 16, y1: 100 }, inkHash: "07".repeat(32) }] };

it("leaves legacy page bytes intact and round-trips v2 with both source readings and weak artwork", () => {
  const legacy = Uint8Array.of(1, 28, 0, 60, 0, 80, 1, 65, 1, 0, 0, 0, 0, 255, 255, 128, 0, 1, 0, 1, 66);
  expect(encodePageEvidence(record)).toEqual(legacy);
  expect(decodePageEvidence(legacy).ocrBaseline).toBeUndefined();
  const bytes = encodePageEvidence({ ...record, ocrBaseline: baseline });
  expect(bytes.slice(0, 2)).toEqual(Uint8Array.of(2, 60));
  expect(bytes.slice(2, legacy.length)).toEqual(legacy.slice(2));
  const decoded = decodePageEvidence(bytes);
  expect(decoded).toMatchObject({ text: "A", ocrReadings: record.ocrReadings, ocrBaseline: baseline });
  expect(encodePageEvidence(decoded)).toEqual(bytes);
  const noAlternates = encodePageEvidence({ ...record, ocrReadings: [], ocrBaseline: baseline });
  expect(decodePageEvidence(noAlternates)).toMatchObject({ ocrBaseline: baseline });
});

it.each([false, true])("authenticates baseline text, location, confidence and original ink (account signature: %s)", async account => {
  const pageContext = { pageNumber: 1, pageCount: 1 };
  const pageEvidence = encodePageEvidence({ ...record, ocrBaseline: baseline });
  const key_id = await computeKeyId(publicKey);
  const metadata = { pdf: true, page_evidence: true, page_number: 1, page_count: 1, timestamp: stamp, key_id,
    identity: { provider: "google", name_source: "google", email: "example@example.org", name: "Example", subject: "123" } };
  const options = account ? { attestation: { ...metadata, public_key: publicKey, signature: encodeBase64Url(await signAsync(
    attestationMessage(metadata, await pageCommitment(metadata, pageEvidence)), decodeBase64Url(privateKey))) } } : { privateKey, publicKey };
  const { seals } = await createQRedSeals({ content: record.text, pageEvidence, pageContext, timestamp: stamp,
    encodingStrategy: "plaintext", ...options });
  const verify = s => verifyQRedSeals(s, account ? "" : publicKey, { [key_id]: publicKey });
  expect(await verify(seals)).toMatchObject({ status: "VALID", signature_valid: true, evidence: { ocrBaseline: baseline } });
  const decoded = decodeSeal(seals[0]);
  for (const change of [{ line: null }, { text: "C" }, { confidence: 58 },
    { bbox: { ...observation.bbox, x0: 8 } }, { inkHash: "cd".repeat(32) }]) {
    const modified = encodePageEvidence({ ...record, ocrBaseline: { ...baseline,
      words: [{ ...observation, ...change }, baseline.words[1]] } });
    const forged = sealString(encodeEnvelope(decoded, decoded.signature, modified, "plaintext"));
    expect((await verify([forged])).status).toBe("INVALID");
  }
});

it("rejects ambiguous sources, invalid fields and excess baseline work before applying evidence", () => {
  const one = change => ({ ...baseline, words: [{ ...observation, ...change }] });
  for (const bad of [
    { ...baseline, profile: 2 }, { ...baseline, width: 4097 }, { ...baseline, width: 4096, height: 4096 },
    { ...baseline, words: [] }, { ...baseline, words: [observation, { ...observation, text: "C", line: null }] },
    one({ line: 1 }), one({ confidence: NaN }), one({ confidence: 25.5 }), one({ confidence: 101 }),
    one({ text: "a\u0000b" }), one({ text: "two words" }), one({ text: "e\u0301" }), one({ text: "\ud800" }),
    one({ inkHash: "CD".repeat(32) }), one({ inkHash: "0".repeat(63) }), one({ inkHash: "g".repeat(64) }),
    one({ bbox: { ...observation.bbox, x1: observation.bbox.x0 } }), one({ bbox: { ...observation.bbox, y1: 161 } }),
    one({ bbox: { ...observation.bbox, x0: .5 } }),
  ]) expect(() => encodeOcrBaseline(bad, 1)).toThrow();
  expect(() => encodeOcrBaseline(one({ text: "é".repeat(513) }), 1)).toThrow(RangeError);
  expect(() => encodeOcrBaseline({ ...baseline, words: Array(257).fill(observation) }, 1)).toThrow(RangeError);
  const words = Array.from({ length: 220 }, (_, i) => ({ ...observation, text: "B".repeat(60),
    bbox: { x0: i, y0: 2, x1: i + 1, y1: 10 } }));
  expect(() => encodeOcrBaseline({ ...baseline, width: 1000, words }, 1)).toThrow(RangeError);
  const huge = { x0: 0, y0: 0, x1: 1200, y1: 900 };
  expect(() => encodeOcrBaseline({ ...baseline, width: 1224, height: 1584, words: [
    { ...observation, bbox: huge }, { ...observation, bbox: { ...huge, x0: 1 } }] }, 1)).toThrow(RangeError);
  expect(() => encodePageEvidence({ ...record, layout: { ...record.layout, mode: 2 }, ocrReadings: [], ocrBaseline: baseline })).toThrow();
});

it("rejects malformed v2 bytes, including invalid UTF-8 and noncanonical lengths", () => {
  const valid = encodePageEvidence({ ...record, ocrBaseline: baseline });
  const section = encodeOcrBaseline(baseline, 1), start = valid.length - section.length;
  const changed = (offset, value) => { const b = valid.slice(); b[offset] = value; return b; };
  for (const [offset, value] of [[0, 1], [0, 3], [1, 28], [1, 124], [1, 32], [start, 2]])
    expect(() => decodePageEvidence(changed(offset, value))).toThrow();
  for (let length = start; length < valid.length; length++)
    expect(() => decodePageEvidence(valid.subarray(0, length))).toThrow();
  for (const bad of [concatenate([valid, Uint8Array.of(0)]),
    concatenate([valid.subarray(0, start + 1), Uint8Array.of(248, 0), valid.subarray(start + 2)]),
    concatenate([valid.subarray(0, start), new Uint8Array(MAX_OCR_BASELINE_BYTES + 1)])])
    expect(() => decodePageEvidence(bad)).toThrow();
  const scalar = Uint8Array.of(1, 12, 99, 1, 1, 1, 1, 1, 1, 70, 1, 65, ...new Uint8Array(32));
  expect(decodeOcrBaseline(scalar, 1).words[0].text).toBe("A");
  for (const [index, value] of [[4, 2], [5, 12], [7, 0], [9, 101], [10, 255], [11, 255]]) {
    const invalid = scalar.slice(); invalid[index] = value;
    expect(() => decodeOcrBaseline(invalid, 1)).toThrow();
  }
  const duplicate = concatenate([scalar, scalar.subarray(4)]); duplicate[3] = 2;
  expect(() => decodeOcrBaseline(duplicate, 1)).toThrow();
});

const page = { ...record, lines: record.layout.lines, ocrBaseline: baseline,
  image: { width: 1, height: 1, data: Uint8ClampedArray.of(255, 255, 255, 255) } };

it("preserves the original record when the first page cannot fit a navigation footer", async () => {
  // A small page can still use a watermark. An impossible fallback footer
  // must only disqualify the optional observations, never the original plan.
  const options = { compactWatermarks: true, encodingStrategy: "zlib" };
  const small = { ...page, width: 96, height: 128, hasPdfText: true, pageNumber: 1 };
  expect(() => planFooterLayout(small.width, 1, { navigation: true })).toThrow(/too small/);
  const original = await planPageEvidence({ ...small, ocrBaseline: undefined }, options);
  const result = await planPageEvidence(small, options);
  expect(result.ocrBaselineOmitted).toBe("capacity");
  expect(result.ocrBaseline).toBeUndefined();
  expect(result.body).toEqual(original.body);
  expect(decodePageEvidence(result.body)).toMatchObject({
    text: record.text, layout: { mode: 3 }, ocrReadings: record.ocrReadings,
  });
  const roomy = await planPageEvidence({ ...small, width: 612, height: 792 }, options);
  expect(decodePageEvidence(roomy.body).ocrBaseline).toEqual(baseline);
});

it("keeps signed line readings when only the advisory baseline crosses the raw evidence limit", async () => {
  // QR capacity is measured after compression. A compressible record can
  // still exceed the raw limit before that check. Drop the whole optional
  // set and preserve the required readings and their signed line boxes.
  const text = "A".repeat(MAX_SEAL_TEXT_BYTES - 32);
  const input = { ...page, text };
  const required = encodePageEvidence({ ...record, text });
  expect(() => encodePageEvidence(input)).toThrow(PageEvidenceSizeError);
  const options = { encodingStrategy: "zlib" };
  const result = await planPageEvidence(input, options);
  expect(result.ocrBaselineOmitted).toBe("capacity");
  expect(result.ocrBaseline).toBeUndefined();
  expect(result.body.length).toBe(required.length);
  expect(result.body.every((byte, i) => byte === required[i])).toBe(true);
  const { seals } = await createQRedSeals({ ...options, content: text, pageEvidence: result.body,
    pageContext: { pageNumber: 1, pageCount: 1 }, privateKey, publicKey, timestamp: stamp });
  expect(seals.length).toBeGreaterThan(1);
  expect(seals.length).toBeLessThanOrEqual(4);
  const verified = await verifyQRedSeals(seals.toReversed(), publicKey);
  expect(verified.status).toBe("VALID");
  expect(verified.content === text).toBe(true);
  expect(verified.evidence.ocrReadings).toEqual(record.ocrReadings);
  expect(verified.evidence.layout.mode).toBe(3);
  expect(verified.evidence.ocrBaseline).toBeUndefined();

  // If the required record itself is oversized, stripping readings to
  // make it fit would silently change the evidence being signed.
  await expect(planPageEvidence({ ...input, text: "A".repeat(MAX_SEAL_TEXT_BYTES) }, options))
    .rejects.toThrow(PageEvidenceSizeError);
}, 30_000);

it("propagates an explicit compression failure during baseline selection", async () => {
  // A transient encoder failure is not a capacity decision. A retry
  // without the baseline would succeed and silently lose observations.
  const compressor = vi.spyOn(globalThis, "CompressionStream").mockImplementationOnce(function () {
    throw new Error("Test compressor unavailable");
  });
  try {
    await expect(planPageEvidence(page, { encodingStrategy: "zlib" })).rejects.toThrow("Test compressor unavailable");
  } finally {
    compressor.mockRestore();
  }
});

it("reserves the signed baseline and its row geometry before spending bytes on the optional visual", async () => {
  const input = { ...page, text: "x".repeat(2790) };
  const options = { encodingStrategy: "plaintext", maxPageSeals: 1 };
  // The previously sealable page still fits, with its complete old evidence.
  // No partial baseline is advertised for the layout that could not fit it.
  for (const [text, cap, attested] of [["x".repeat(2790), 1, false], ["x".repeat(11485), 4, false],
    ["x".repeat(2150), 1, true]]) {
    const settings = { ...options, maxPageSeals: cap, attested };
    const result = await planPageEvidence({ ...input, text }, settings);
    const legacy = await planPageEvidence({ ...input, text, ocrBaseline: undefined }, settings);
    expect(result.ocrBaselineOmitted).toBe("capacity");
    expect(result.ocrBaseline).toBeUndefined();
    expect(result.body).toEqual(legacy.body);
    expect(decodePageEvidence(result.body).ocrReadings).toEqual(record.ocrReadings);
  }
  await expect(planPageEvidence({ ...input, text: "x".repeat(3100) }, options)).rejects.toThrow(/1-QR limit/);
  // A malformed record must fail even when the baseline would not fit.
  await expect(planPageEvidence({ ...input, ocrBaseline: { ...baseline, profile: 42 } }, options)).rejects.toThrow(/baseline/);
  const plan = await planPageEvidence(input, { ...options, maxPageSeals: 4 });
  expect(decodePageEvidence(plan.pageEvidence)).toMatchObject({ text: input.text, layout: { mode: 3 }, ocrBaseline: baseline });
  const boundary = await planPageEvidence({ ...input, text: "x".repeat(2390) },
    { encodingStrategy: "plaintext", attested: true });
  expect(decodePageEvidence(boundary.pageEvidence)).toMatchObject({ visual: null, ocrBaseline: baseline });
});

it("keeps compact OCR evidence within the original QR allocation and the printed footer's module size", async () => {
  const letter = { ...page, width: 612, height: 792, hasPdfText: true };
  const compact = { encodingStrategy: "plaintext", compactWatermarks: true };
  // Optional observations must fit the old QR allocation and a readable
  // fallback if the rendered watermark fails. The first record would go
  // from one QR to four. The second stays in four
  // pieces, but the first-page legal footer has only 124 points per symbol.
  for (const textLength of [2790, 5810]) {
    const input = { ...letter, text: "x".repeat(textLength) };
    const result = await planPageEvidence(input, compact);
    const original = await planPageEvidence({ ...input, ocrBaseline: undefined }, compact);
    expect(result.ocrBaselineOmitted).toBe("capacity");
    expect(result.body).toEqual(original.body);
    const sheets = await planPageEvidence(input, { encodingStrategy: "plaintext", maxPageSeals: 4096 });
    expect(decodePageEvidence(sheets.body).ocrBaseline).toEqual(baseline);
  }
  const roomy = await planPageEvidence({ ...letter, text: "x".repeat(3100) }, compact);
  expect(decodePageEvidence(roomy.body).ocrBaseline).toEqual(baseline);
});

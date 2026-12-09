import { beforeAll, expect, it } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { encodeChunk, qrPayloadBytes, sealString, sha256 } from "../sealFormat.js";
import { createMultipartCandidateResolver, hasCompleteMultipartCandidate,
  MAX_PHOTO_MULTIPART_CHECKS, MAX_PHOTO_MULTIPART_PARTS, MAX_PHOTO_MULTIPART_CHARACTERS } from "./multipartCandidates.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const collection = texts => ({ status: "found-multiple", texts });
let chunks, otherChunks, single, envelope;
const corrupt = (text, mask = 1) => {
  const bytes = qrPayloadBytes(text); bytes[bytes.length - 1] ^= mask;
  return sealString(bytes);
};
const split = async (bytes, count = 4) => {
  const digest = await sha256(bytes);
  return Array.from({ length: count }, (_, index) => sealString(encodeChunk(digest, index, count,
    bytes.slice(Math.floor(index * bytes.length / count), Math.floor((index + 1) * bytes.length / count)))));
};
beforeAll(async () => {
  const original = (await createQRedSeals({ ...keys, content: "Fictional public recovery fixture: 720.00",
    encodingStrategy: "plaintext", timestamp: "2026-12-02T00:00:00Z" })).seals[0];
  envelope = qrPayloadBytes(original);
  chunks = await split(envelope);
  const other = (await createQRedSeals({ ...keys, content: "Independent fictional record: 850.00",
    encodingStrategy: "plaintext", timestamp: "2026-12-02T00:00:00Z" })).seals[0];
  otherChunks = await split(qrPayloadBytes(other));
  single = (await createQRedSeals({ ...keys, content: "A third independent fictional original",
    encodingStrategy: "plaintext", timestamp: "2026-12-02T00:00:00Z" })).seals[0];
});

it("requires every chunk of the same consistent group before searching alternatives", async () => {
  expect(hasCompleteMultipartCandidate(collection(chunks.slice(1)))).toBe(false);
  expect(hasCompleteMultipartCandidate(collection([chunks[0], ...otherChunks.slice(1)]))).toBe(false);
  expect(hasCompleteMultipartCandidate(collection(chunks))).toBe(true);
  const incomplete = collection([corrupt(chunks[0]), chunks[0], chunks[1], ...otherChunks.slice(2)]);
  const resolved = await createMultipartCandidateResolver()(incomplete);
  expect(resolved).toMatchObject({ action: incomplete, retry: false, checks: 0 });
});

it("retains correct pieces and selects only an assembled digest-consistent alternative", async () => {
  const damaged = corrupt(chunks[0]), newerDamaged = corrupt(chunks[0], 2);
  const resolve = createMultipartCandidateResolver({ publicKey: keys.publicKey });
  const first = collection([damaged, ...chunks.slice(1)]);
  expect(await resolve(first)).toMatchObject({ action: first, retry: true, skipPayloads: first.texts, checks: 1 });
  const result = await resolve(collection([damaged, chunks[0], newerDamaged, ...chunks.slice(1)]));
  expect(result).toMatchObject({ action: collection(chunks), retry: false, checks: 3 });
  await expect(verifyQRedSeals(result.action.texts, keys.publicKey)).resolves.toMatchObject({ status: "VALID" });
});

// Most printed pieces were already read correctly. Prefer changing one
// piece at a time before combinations that replace several stable readings.
// Within a piece, new optical evidence gets the first opportunity.
// Stable IDs preserve the first reading for each piece even when later
// stages return their new readings before the retained partials.
it("tries a new piece against retained good pieces before replacing several pieces", async () => {
  const resolve = createMultipartCandidateResolver({ publicKey: keys.publicKey });
  const first = [corrupt(chunks[0]), ...chunks.slice(1)];
  await resolve(collection(first));
  // Later optical passes may report new guesses before the retained set.
  const next = [corrupt(chunks[3]), corrupt(chunks[2]), chunks[0], ...first];
  expect(await resolve(collection(next))).toMatchObject({ action: collection(chunks), retry: false, checks: 2 });
});

// record_id is produced only after the complete chunk digest,
// envelope format and body have passed normal verifier checks.
// A wrong/missing key still has the usual INVALID/UNVERIFIED result;
// it is never evidence that an optical reading must be discarded.
it.each([["", "UNVERIFIED"], ["Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI", "INVALID"]])(
  "resolves assembled integrity without inventing authority when the imported key is %s", async (publicKey, status) => {
    const resolve = createMultipartCandidateResolver({ publicKey, canAuthenticate: async () => false });
    const result = await resolve(collection([corrupt(chunks[0]), ...chunks, corrupt(chunks[2])]));
    expect(result).toMatchObject({ action: collection(chunks), retry: false });
    await expect(verifyQRedSeals(result.action.texts, publicKey)).resolves.toMatchObject({ status, signature_valid: false });
  });

it("preserves every independent record, including an incomplete group and a single original", async () => {
  const texts = [corrupt(chunks[0]), ...chunks, ...otherChunks.slice(1), single];
  const resolved = await createMultipartCandidateResolver({ publicKey: keys.publicKey })(collection(texts));
  expect(resolved.action.texts).toEqual([...chunks, ...otherChunks.slice(1), single]);
  const groups = await verifySealCollection(resolved.action.texts, keys.publicKey);
  expect(groups.map(group => group.status)).toEqual(["VALID", "INCOMPLETE", "VALID"]);
});

it("does not hide one invalid complete document when another document verifies", async () => {
  const invalid = [corrupt(chunks[0]), ...chunks.slice(1)];
  const resolved = await createMultipartCandidateResolver({ publicKey: keys.publicKey })(
    collection([...invalid, ...otherChunks, corrupt(otherChunks[1])]));
  expect(resolved).toMatchObject({ action: collection([...invalid, ...otherChunks]), retry: true, skipPayloads: invalid });
  const groups = await verifySealCollection(resolved.action.texts, keys.publicKey);
  expect(groups.map(group => group.status)).toEqual(["INVALID", "VALID"]);
});

it("does not discard a conflicting group with inconsistent chunk counts", async () => {
  const record = decodeSeal(chunks[0]);
  const mismatched = sealString(encodeChunk(record.digest, 0, 5, record.data));
  const action = collection([...chunks, mismatched]);
  expect(await createMultipartCandidateResolver({ publicKey: keys.publicKey })(action))
    .toMatchObject({ action, retry: false, checks: 0 });
  await expect(verifyQRedSeals(action.texts, keys.publicKey)).resolves.toMatchObject({ status: "INVALID" });
});

it("deduplicates repeated strings before enumerating combinations or retaining a failure", async () => {
  const bad = corrupt(chunks[0]);
  const repeated = collection([...Array(150).fill(bad), ...Array(100).fill(chunks[1]), ...chunks.slice(2)]);
  const resolve = createMultipartCandidateResolver();
  expect(await resolve(repeated)).toMatchObject({ action: collection([bad, ...chunks.slice(1)]), retry: true, checks: 1 });
  expect(await resolve(collection([...repeated.texts, chunks[0]])))
    .toMatchObject({ action: collection(chunks), retry: false, checks: 2 });
});

// A photo can have many conflicting readings for a few printed symbols.
// Bound the Cartesian search across retries, but let the last permitted
// check recover the signed original. A cached hit costs no extra check.
it.each([31, 32])("tries a corrective reading after %i failed checks", async failures => {
  const alternatives = Array.from({ length: failures }, (_, i) => corrupt(chunks[0], i + 1));
  const first = collection([...alternatives, ...chunks.slice(1)]);
  const resolve = createMultipartCandidateResolver({ publicKey: keys.publicKey });
  expect(await resolve(first)).toMatchObject({ action: first, retry: true, bounded: false, checks: failures });
  const next = collection([...first.texts, chunks[0]]);
  const result = await resolve(next);
  if (failures === 32) {
    expect(result).toMatchObject({ action: next, retry: true, bounded: true, checks: 32 });
    return;
  }
  expect(result).toMatchObject({ action: collection(chunks), retry: false, bounded: false, checks: 32 });
  await expect(verifyQRedSeals(result.action.texts, keys.publicKey)).resolves.toMatchObject({ status: "VALID" });
  expect(await resolve(next)).toEqual(result);
});

// With two readings per part, five parts have 32 combinations and six
// have 64. Only replacing every damaged reading yields the signed bytes.
it.each([5, 6])("bounds combinations across %i independently ambiguous parts", async count => {
  const parts = await split(envelope, count);
  const action = collection(parts.flatMap(part => [corrupt(part), part]));
  const resolve = createMultipartCandidateResolver({ publicKey: keys.publicKey });
  const result = await resolve(action);
  expect(result.checks).toBe(32);
  if (count === 5) {
    expect(result).toMatchObject({ action: collection(parts), retry: false, bounded: false });
    await expect(verifyQRedSeals(result.action.texts, keys.publicKey)).resolves.toMatchObject({ status: "VALID" });
  } else {
    expect(result).toMatchObject({ action, retry: true, bounded: true, skipPayloads: action.texts });
  }
});

// The resolver outlives individual verification calls. Retain optical
// strings and decision flags only. Caching the verifier result would
// keep decoded document bodies alive throughout subsequent retries.
it("caches only numeric optical IDs and integrity decisions across retries", async () => {
  const NativeMap = globalThis.Map, retained = [];
  let resolve;
  // Observe only maps allocated during synchronous resolver construction.
  // Restore Map before any parsing, cryptography or asynchronous work.
  try {
    globalThis.Map = class extends NativeMap {
      constructor(...args) { super(...args); retained.push(this); }
    };
    resolve = createMultipartCandidateResolver({ publicKey: keys.publicKey });
  } finally {
    globalThis.Map = NativeMap;
  }
  const action = collection([corrupt(chunks[0]), ...chunks]);
  expect(await resolve(action)).toMatchObject({ action: collection(chunks), checks: 2 });
  expect(await resolve(action)).toMatchObject({ action: collection(chunks), checks: 2 });
  expect(retained).toHaveLength(2);
  const ids = retained.find(map => map.has(chunks[0]));
  expect([...ids.keys()]).toEqual(action.texts);
  for (const value of ids.values()) expect(Number.isInteger(value)).toBe(true);
  const cache = retained.find(map => map !== ids);
  expect(cache.size).toBe(2);
  for (const key of cache.keys()) expect(key).toMatch(/^\d+(,\d+){3}$/);
  expect([...cache.values()]).toStrictEqual([
    { intact: false, signatureFailed: false },
    { intact: true, signatureFailed: false },
  ]);
});

it("caps digest/signature checks across successive collections and preserves the unresolved evidence", async () => {
  const alternatives = Array.from({ length: MAX_PHOTO_MULTIPART_CHECKS + 1 }, (_, index) => corrupt(chunks[0], index + 1));
  const action = collection([...alternatives, ...chunks.slice(1)]);
  const resolve = createMultipartCandidateResolver();
  expect(await resolve(action)).toMatchObject({ action, retry: true, bounded: true, checks: MAX_PHOTO_MULTIPART_CHECKS });
  const withGood = collection([...action.texts, chunks[0]]);
  expect(await resolve(withGood)).toMatchObject({ action: withGood, retry: true, bounded: true, checks: MAX_PHOTO_MULTIPART_CHECKS });
});

it("cancels between candidate checks while preserving the full unresolved set", async () => {
  const action = collection([corrupt(chunks[0]), ...chunks]);
  let permits = 0;
  const resolve = createMultipartCandidateResolver({ shouldContinue: () => ++permits === 1 });
  expect(await resolve(action)).toMatchObject({ action, retry: true, checks: 1 });
});

// The photo search limit is independent of the larger wire-format limit.
// Above 16 parts preserve the evidence for collection without enumerating it.
it("checks a 16-part original but leaves 17 parts to normal collection", async () => {
  for (const count of [16, 17]) {
    const action = collection(await split(envelope, count));
    await expect(verifyQRedSeals(action.texts, keys.publicKey)).resolves.toMatchObject({ status: "VALID" });
    expect(hasCompleteMultipartCandidate(action)).toBe(count === 16);
    expect(await createMultipartCandidateResolver({ publicKey: keys.publicKey })(action))
      .toMatchObject({ action, retry: false, checks: count === 16 ? 1 : 0 });
  }
});

it("allows 65,536 unique characters and bounds one more before verifying either group", async () => {
  // Two complete groups of 16 distinct, parseable 2,048-character chunks.
  // Deliberately wrong digests make both verification attempts observable.
  const texts = [1, 2].flatMap(tag => Array.from({ length: 16 }, (_, index) =>
    sealString(encodeChunk(new Uint8Array(32).fill(tag), index, 16, new Uint8Array(1478)))));
  expect(texts.join("")).toHaveLength(65536);
  const exact = collection([...texts, texts[0]]);
  const over = collection([texts[0].replace("#", "x#"), ...texts.slice(1)]);
  expect(over.texts.join("")).toHaveLength(65537);
  expect(hasCompleteMultipartCandidate(over)).toBe(true);
  const resolve = createMultipartCandidateResolver();
  expect(await resolve(over)).toEqual({ action: over, retry: false, bounded: true });
  expect(await resolve(exact)).toMatchObject({ action: collection(texts), retry: true, bounded: false, checks: 2 });
});

it("bounds multipart size and retained character volume before doing cryptographic work", async () => {
  const large = collection(await split(envelope, MAX_PHOTO_MULTIPART_PARTS + 1));
  expect(await createMultipartCandidateResolver()(large)).toMatchObject({ action: large, retry: false, checks: 0 });
  const oversized = collection(["x".repeat(MAX_PHOTO_MULTIPART_CHARACTERS + 1)]);
  expect(await createMultipartCandidateResolver()(oversized)).toMatchObject({ action: oversized, retry: false, bounded: true });
});

it("keeps an intact but invalid signature invalid, and retries only with a matching trusted key", async () => {
  const tampered = envelope.slice(); tampered[tampered.length - 1] ^= 1;
  const signedWrong = collection(await split(tampered));
  const resolve = createMultipartCandidateResolver({ publicKey: keys.publicKey, canAuthenticate: async () => true });
  expect(await resolve(signedWrong)).toMatchObject({ action: signedWrong, retry: true });
  await expect(verifyQRedSeals(signedWrong.texts, keys.publicKey))
    .resolves.toMatchObject({ status: "INVALID", error_message: "Digital signature verification failed" });
});

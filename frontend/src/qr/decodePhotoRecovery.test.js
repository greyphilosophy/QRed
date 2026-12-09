import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { signAsync } from "@noble/ed25519";
import { attestationMessage, pageCommitment } from "../attestation.js";
import { computeKeyId } from "../sealSignature.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { decodeBase64Url, encodeBase64Url, encodeChunk, qrPayloadBytes, sealString, sha256 } from "../sealFormat.js";
import { createPhotoScan } from "./decodePhoto.js";
import { decodePhotoWithRecovery, MAX_PHOTO_CANDIDATE_CHECKS } from "./decodePhotoRecovery.js";

vi.mock("./decodePhoto.js", () => ({ createPhotoScan: vi.fn() }));
const authorities = vi.hoisted(() => ({}));
vi.mock("../trustedAuthorities.json", () => ({ default: authorities }));
const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const image = { width: 2, height: 3, data: new Uint8ClampedArray(24) };
const found = text => ({ status: "found", text });
const collection = texts => ({ status: "found-multiple", texts });
const corrupt = text => {
  const bytes = qrPayloadBytes(text); bytes[bytes.length - 1] ^= 1;
  return sealString(bytes);
};
let good, bad, chunks, accountGood, accountBad, accountChunks, authorityId;
beforeAll(async () => {
  const sealed = await createQRedSeals({ ...keys, content: "Fictional additional charge: 720.00",
    encodingStrategy: "plaintext", timestamp: "2026-12-02T00:00:00Z" });
  good = sealed.seals[0];
  const damaged = qrPayloadBytes(good);
  damaged[damaged.length - 6] = "1".charCodeAt(0);
  bad = sealString(damaged);
  chunks = (await createQRedSeals({ ...keys, content: "Fictional multipart record. ".repeat(150),
    encodingStrategy: "plaintext", timestamp: "2026-12-02T00:00:00Z" })).seals;
  authorityId = await computeKeyId(keys.publicKey);
  const content = "Fictional account-attested letter";
  const metadata = { pdf: false, timestamp: "2026-12-02T00:00:00Z", key_id: authorityId,
    identity: { provider: "google", name_source: "google", email: "fictional@example.com", name: "Fictional", subject: "123" } };
  const signature = await signAsync(attestationMessage(metadata, await pageCommitment(metadata, content)),
    decodeBase64Url(keys.privateKey));
  accountGood = (await createQRedSeals({ content, encodingStrategy: "plaintext",
    attestation: { ...metadata, public_key: keys.publicKey, signature: encodeBase64Url(signature) } })).seals[0];
  const accountBytes = qrPayloadBytes(accountGood); accountBytes[accountBytes.length - 1] ^= 1;
  accountBad = sealString(accountBytes);
  const accountEnvelope = qrPayloadBytes(accountGood), accountDigest = (await sha256(accountEnvelope)).slice(0, 16);
  const partSize = Math.ceil(accountEnvelope.length / 4);
  accountChunks = Array.from({ length: 4 }, (_, index) => sealString(encodeChunk(accountDigest, index, 4,
    accountEnvelope.slice(index * partSize, (index + 1) * partSize), "4")));
});
beforeEach(() => { vi.clearAllMocks(); Object.keys(authorities).forEach(key => delete authorities[key]); });
afterEach(() => vi.restoreAllMocks());

it("resumes the same optical iterator after a bad signature and keeps same-ID alternatives separate", async () => {
  expect(decodeSeal(bad).document_id).toBe(decodeSeal(good).document_id);
  expect((await verifyQRedSeals([bad], keys.publicKey)).status).toBe("INVALID");
  const replies = [], progress = vi.fn(), rejected = vi.fn(), closed = vi.fn();
  createPhotoScan.mockImplementation(function* (pixels, options) {
    expect(pixels).toBe(image);
    try {
      options.onProgress({ status: "found-multiple", texts: [bad] });
      replies.push(yield found(bad));
      options.onProgress({ status: "found-multiple", texts: [good] });
      yield found(good);
      throw new Error("Accepted candidate should close optical search");
    } finally { closed(); }
  });
  const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey: keys.publicKey,
    onProgress: progress, onRejectedCandidate: rejected });
  expect(result).toEqual(found(good));
  expect(replies).toEqual([false]);
  expect(createPhotoScan).toHaveBeenCalledTimes(1);
  expect(progress).not.toHaveBeenCalled();
  expect(rejected).toHaveBeenCalledWith(found(bad));
  expect(closed).toHaveBeenCalledOnce();
});

// Preserve the first rejected reading if no better optical candidate is
// recovered, so the verifier still shows the failure instead of hiding
// it behind "no seal found". Keep alternatives out of the seal set.
it("preserves the rejected seal for normal verification if later recovery finds nothing", async () => {
  createPhotoScan.mockImplementation(function* () {
    yield found(bad);
    return { status: "feedback", message: "No further candidate" };
  });
  expect(await decodePhotoWithRecovery(image, { publicKey: keys.publicKey })).toEqual(found(bad));
});

it.each(["", "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI", "malformed key"])(
  "does not reject optical evidence when the matching public key is unavailable (%s)", async publicKey => {
    const resumed = vi.fn();
    createPhotoScan.mockImplementation(function* () {
      yield found(bad); resumed(); yield found(good);
    });
    expect(await decodePhotoWithRecovery(image, { publicKey })).toEqual(found(bad));
    expect(resumed).not.toHaveBeenCalled();
  });

it("keeps genuine multipart progress and collection distinct from a rejected original", async () => {
  const partial = { status: "found-multiple", texts: [chunks[0]] };
  const result = { status: "found-multiple", texts: chunks }, progress = vi.fn();
  createPhotoScan.mockImplementation(function* (_, options) {
    yield found(bad);
    options.onProgress(partial);
    return result;
  });
  expect(await decodePhotoWithRecovery(image, { publicKey: keys.publicKey, onProgress: progress })).toEqual(result);
  expect(progress).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenCalledWith(partial);
  expect((await verifyQRedSeals(chunks, keys.publicKey)).status).toBe("VALID");
});

// A missing authority or a different imported key cannot establish that
// the optical reading is wrong. Keep the normal UNVERIFIED/INVALID UI
// outcome; never manufacture a trusted key from the seal itself.
it.each([true, false])("uses only already-trusted account authority keys (available=%s)", async available => {
  if (available) authorities[authorityId] = keys.publicKey;
  const resumed = vi.fn();
  createPhotoScan.mockImplementation(function* () {
    yield found(accountBad); resumed(); yield found(accountGood);
  });
  const result = await decodePhotoWithRecovery(image);
  expect(result).toEqual(found(available ? accountGood : accountBad));
  expect(resumed).toHaveBeenCalledTimes(available ? 1 : 0);
  expect((await verifyQRedSeals([result.text], "")).status).toBe(available ? "VALID" : "UNVERIFIED");
});

// Eight signature checks are available for single originals. Keep the
// first rejection if a correction would require a ninth check.
it.each([7, 8])("limits retries after %i distinct invalid originals", async failures => {
  const readings = Array.from({ length: failures }, (_, index) => {
    const bytes = qrPayloadBytes(good);
    bytes[bytes.length - 1] = 65 + index;
    return sealString(bytes);
  });
  const correction = vi.fn();
  createPhotoScan.mockImplementation(function* () {
    for (const text of readings) yield found(text);
    correction();
    return found(good);
  });
  const result = await decodePhotoWithRecovery(image, { publicKey: keys.publicKey });
  expect(correction).toHaveBeenCalledTimes(failures === 7 ? 1 : 0);
  expect(result).toEqual(found(failures === 7 ? good : readings[0]));
  await expect(verifyQRedSeals([result.text], keys.publicKey))
    .resolves.toMatchObject({ status: failures === 7 ? "VALID" : "INVALID" });
});

it("bounds candidate verification and returns the original failure without collecting alternatives", async () => {
  let offered = 0;
  createPhotoScan.mockImplementation(function* () {
    for (let n = 0; n < 50; n++) { offered++; yield found(bad); }
  });
  expect(await decodePhotoWithRecovery(image, { publicKey: keys.publicKey })).toEqual(found(bad));
  expect(offered).toBe(MAX_PHOTO_CANDIDATE_CHECKS);
});

it("does not resume after signature verification consumes the original deadline", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const resumed = vi.fn();
  createPhotoScan.mockImplementation(function* () {
    yield found(bad); resumed(); yield found(good);
  });
  const result = await decodePhotoWithRecovery(image, { publicKey: keys.publicKey,
    maxDurationMs: 100, onRejectedCandidate: () => { now = 101; } });
  expect(result).toMatchObject({ ...found(bad), timedOut: true });
  expect(resumed).not.toHaveBeenCalled();
  expect(createPhotoScan.mock.calls[0][1].maxDurationMs).toBe(100);
});

it("accepts ordinary non-seal scan results without inventing signature checks", async () => {
  // eslint-disable-next-line require-yield -- A terminal generator must return without yielding a resumable seal candidate.
  createPhotoScan.mockImplementation(function* () { return found("A normal QR message"); });
  expect(await decodePhotoWithRecovery(image, { publicKey: keys.publicKey })).toEqual(found("A normal QR message"));
});

// Complete indexes alone say nothing about the assembled digest. Withhold
// even an intact-looking set from watchdog progress until verification.
// Incomplete chunks still checkpoint promptly. A rejected complete
// variant must never replace that checkpoint with an apparent success.
it("withholds a complete set even alongside a different incomplete document", async () => {
  const partial = collection(accountChunks.slice(1));
  const mixed = collection([...partial.texts, ...chunks]);
  const progress = vi.fn();
  createPhotoScan.mockImplementation(function* (_, options) {
    options.onProgress(partial);
    options.onProgress(mixed);
    yield mixed;
    throw new Error("A valid complete record should not trigger an optical retry");
  });
  const result = await decodePhotoWithRecovery(image, { publicKey: keys.publicKey, onProgress: progress });
  expect(progress.mock.calls).toEqual([[partial]]);
  expect(result).toEqual(mixed);
});

it("resumes a complete digest-invalid collection, withholds it from progress, and uses a later alternative", async () => {
  const partial = collection(chunks.slice(1)), first = collection([corrupt(chunks[0]), ...chunks.slice(1)]);
  const replies = [], progress = vi.fn(), rejected = vi.fn(), closed = vi.fn();
  createPhotoScan.mockImplementation(function* (_, options) {
    try {
      options.onProgress(partial);
      options.onProgress(first);
      replies.push(yield first);
      // Even a terminal single chunk is new evidence for the retained set.
      return found(chunks[0]);
    } finally { closed(); }
  });
  const result = await decodePhotoWithRecovery(image, { publicKey: keys.publicKey,
    onProgress: progress, onRejectedCandidate: rejected });
  expect(result).toEqual(collection(chunks));
  expect(replies).toEqual([{ retryMultipart: true, texts: first.texts, skipPayloads: first.texts }]);
  expect(createPhotoScan).toHaveBeenCalledOnce();
  expect(progress.mock.calls).toEqual([[partial]]);
  expect(rejected).toHaveBeenCalledWith(first);
  expect(closed).toHaveBeenCalledOnce();
  await expect(verifyQRedSeals(result.texts, keys.publicKey)).resolves.toMatchObject({ status: "VALID" });
});

it.each([["", "UNVERIFIED"], ["Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI", "INVALID"]])(
  "recovers multipart integrity while retaining the normal result for key %s", async (publicKey, status) => {
    createPhotoScan.mockImplementation(function* () {
      yield collection([corrupt(chunks[0]), ...chunks.slice(1)]);
      return found(chunks[0]);
    });
    const result = await decodePhotoWithRecovery(image, { publicKey });
    expect(result).toEqual(collection(chunks));
    await expect(verifyQRedSeals(result.texts, publicKey)).resolves.toMatchObject({ status, signature_valid: false });
  });

it.each([true, false])("uses the normal authority registry for recovered account multipart seals (available=%s)", async available => {
  if (available) authorities[authorityId] = keys.publicKey;
  const resumed = vi.fn();
  createPhotoScan.mockImplementation(function* () {
    yield collection([corrupt(accountChunks[0]), ...accountChunks.slice(1)]);
    resumed();
    return found(accountChunks[0]);
  });
  const result = await decodePhotoWithRecovery(image);
  expect(result).toEqual(collection(accountChunks));
  expect(resumed).toHaveBeenCalledOnce();
  await expect(verifyQRedSeals(result.texts, "")).resolves.toMatchObject({ status: available ? "VALID" : "UNVERIFIED",
    signature_valid: available, identity_authenticated: available });
});

// A failed digest cannot identify which piece was wrong. Retain every
// alternative and independent record, but stop requesting optical work
// once the resolver exhausts its budget. With one check left a later
// correction must still be able to use the retained good pieces.
it.each([31, 33])("handles %i competing first chunks without losing independent evidence", async count => {
  const alternatives = Array.from({ length: count }, (_, index) => {
    const bytes = qrPayloadBytes(accountChunks[0]);
    bytes[bytes.length - 1] ^= index + 1;
    return sealString(bytes);
  });
  const first = collection([...alternatives, ...accountChunks.slice(1), chunks[0]]);
  const resumed = vi.fn(), rejected = vi.fn();
  authorities[authorityId] = keys.publicKey;
  createPhotoScan.mockImplementation(function* () {
    const reply = yield first;
    resumed(reply);
    return found(accountChunks[0]);
  });
  const result = await decodePhotoWithRecovery(image, { onRejectedCandidate: rejected });
  expect(rejected.mock.calls).toEqual([[first]]);
  if (count === 33) {
    expect(resumed).not.toHaveBeenCalled();
    expect(result).toEqual(first);
    return;
  }
  expect(resumed).toHaveBeenCalledWith({ retryMultipart: true, texts: first.texts,
    skipPayloads: first.texts.slice(0, -1) });
  expect(result).toEqual(collection([...accountChunks, chunks[0]]));
  await expect(verifyQRedSeals(result.texts.slice(0, -1), ""))
    .resolves.toMatchObject({ status: "VALID", identity_authenticated: true });
});

// A terminal partial reading must not hide a previously complete but
// invalid multipart set, nor lose other legitimate records. It may also
// provide exactly the missing alternative needed to resolve that set.
it("retains a complete failure alongside a later incomplete independent record", async () => {
  const first = collection([corrupt(chunks[0]), ...chunks.slice(1)]);
  createPhotoScan.mockImplementation(function* () { yield first; return found(accountChunks[0]); });
  expect(await decodePhotoWithRecovery(image, { publicKey: keys.publicKey }))
    .toEqual(collection([...first.texts, accountChunks[0]]));
});

it.each([
  { status: "feedback", message: "No more seals" },
  found("An ordinary QR message"),
  collection(["Ordinary QR one", "Ordinary QR two"]),
])("preserves a complete invalid multipart fallback when later reading returns %j", async terminal => {
  const first = collection([corrupt(chunks[0]), ...chunks.slice(1)]);
  createPhotoScan.mockImplementation(function* () { yield first; return terminal; });
  expect(await decodePhotoWithRecovery(image, { publicKey: keys.publicKey })).toEqual(first);
});

it("does not renew the photo deadline when a multipart digest fails", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const first = collection([corrupt(chunks[0]), ...chunks.slice(1)]), resumed = vi.fn();
  createPhotoScan.mockImplementation(function* () { yield first; resumed(); return found(chunks[0]); });
  const result = await decodePhotoWithRecovery(image, { publicKey: keys.publicKey, maxDurationMs: 100,
    onRejectedCandidate: () => { now = 101; } });
  expect(result).toMatchObject({ ...first, timedOut: true });
  expect(resumed).not.toHaveBeenCalled();
  expect(createPhotoScan.mock.calls[0][1].maxDurationMs).toBe(100);
});

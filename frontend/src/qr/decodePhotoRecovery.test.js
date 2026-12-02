import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { signAsync } from "@noble/ed25519";
import { attestationMessage, pageCommitment } from "../attestation.js";
import { computeKeyId } from "../sealSignature.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { decodeBase64Url, encodeBase64Url, qrPayloadBytes, sealString } from "../sealFormat.js";
import { createPhotoScan } from "./decodePhoto.js";
import { decodePhotoWithRecovery, MAX_PHOTO_CANDIDATE_CHECKS } from "./decodePhotoRecovery.js";

vi.mock("./decodePhoto.js", () => ({ createPhotoScan: vi.fn() }));
const authorities = vi.hoisted(() => ({}));
vi.mock("../trustedAuthorities.json", () => ({ default: authorities }));
const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const image = { width: 2, height: 3, data: new Uint8ClampedArray(24) };
const found = text => ({ status: "found", text });
let good, bad, chunks, accountGood, accountBad, authorityId;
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

import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { encodeChunk, qrPayloadBytes, sealString, sha256 } from "../sealFormat.js";
import { repackPageSeals } from "../sealRepacking.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { createMultipartCandidateResolver } from "./multipartCandidates.js";
import { photoScanCheckpoint, MAX_PHOTO_PAYLOAD_CHARACTERS } from "./photoScanActions.js";

const collection = texts => ({ status: "found-multiple", texts });
let chunks, otherChunks, reference, rejected;
beforeAll(async () => {
  const fixture = name => JSON.parse(readFileSync(new URL(
    `../../../tests/fixtures/${name}/expected.json`, import.meta.url), "utf8"));
  reference = fixture("adaptive-watermark");
  chunks = await repackPageSeals(reference.seals);
  otherChunks = await repackPageSeals(fixture("content-aware-watermark").seals);
  const damaged = qrPayloadBytes(chunks[0]); damaged[damaged.length - 1] ^= 1;
  rejected = collection([sealString(damaged), ...chunks.slice(1)]);
});

// A rejected single original stays separate from genuine partial progress.
// Even a two-piece rejected set, however, contains evidence withheld while
// checking its digest. A watchdog timeout must keep both pieces and later
// alternatives so the normal verifier can still recover the signed record.
it("combines a corrective reading with the smallest rejected multipart set", async () => {
  const bytes = qrPayloadBytes(reference.seals[0]), digest = await sha256(bytes);
  const middle = Math.floor(bytes.length / 2);
  const first = sealString(encodeChunk(digest, 0, 2, bytes.slice(0, middle)));
  const second = sealString(encodeChunk(digest, 1, 2, bytes.slice(middle)));
  const damaged = qrPayloadBytes(first);
  damaged[damaged.length - 1] ^= 1;
  const fallback = collection([sealString(damaged), second]);
  await expect(verifyQRedSeals(fallback.texts, reference.publicKey)).resolves.toMatchObject({ status: "INVALID" });
  const result = photoScanCheckpoint({ status: "found", text: first }, fallback);
  expect(result).toEqual(collection([...fallback.texts, first]));
  const resolved = await createMultipartCandidateResolver({ publicKey: reference.publicKey })(result);
  expect(resolved.action).toEqual(collection([first, second]));
  await expect(verifyQRedSeals(resolved.action.texts, reference.publicKey)).resolves.toMatchObject({ status: "VALID" });
});

it("keeps the rejected checkpoint and its metadata when no later payload arrives", () => {
  const fallback = { ...rejected, timedOut: true };
  expect(photoScanCheckpoint(null, fallback)).toEqual(fallback);
  expect(photoScanCheckpoint(collection([]), fallback)).toEqual(fallback);
});

it("counts distinct checkpoint readings up to 65,536 characters before falling back", () => {
  // Each framed chunk occupies 2,048 characters. One reading overlaps
  // the rejected pair and must not consume the allowance a second time.
  const group = (tag, count) => Array.from({ length: count }, (_, index) =>
    sealString(encodeChunk(new Uint8Array(32).fill(tag), index, count, new Uint8Array(1478))));
  const pair = group(1, 2), later = group(2, 31).slice(1);
  const fallback = collection(pair), combined = [...pair, ...later];
  expect(combined.join("")).toHaveLength(65536);
  expect(photoScanCheckpoint(collection([pair[1], ...later]), fallback)).toEqual(collection(combined));
  later[0] = later[0].replace("#", "x#");
  expect([...pair, ...later].join("")).toHaveLength(65537);
  expect(photoScanCheckpoint(collection(later), fallback)).toEqual(fallback);
});

it("retains the fourth recovered piece and the real failure when a complete multipart retry times out", async () => {
  const before = structuredClone(rejected), partial = collection(rejected.texts.slice(0, 3));
  const result = photoScanCheckpoint(partial, rejected);
  expect(result).toEqual(rejected);
  expect(rejected).toEqual(before);
  await expect(verifyQRedSeals(result.texts, reference.publicKey))
    .resolves.toMatchObject({ status: "INVALID", error_message: "Seal set digest does not match its contents" });
});

it("retains a later corrective reading and an independent partial record without claiming validity", async () => {
  const partial = collection([chunks[0], rejected.texts[1], otherChunks[0]]);
  const before = structuredClone({ partial, rejected });
  const result = photoScanCheckpoint(partial, rejected);
  expect(result.texts).toEqual([...rejected.texts, chunks[0], otherChunks[0]]);
  expect({ partial, rejected }).toEqual(before);
  // The checkpoint is still ambiguous. Only the normal bounded resolver can
  // select the digest-consistent record, then normal verification authenticates it.
  const resolved = await createMultipartCandidateResolver({ publicKey: reference.publicKey })(result);
  expect(resolved.action.texts).toEqual([...chunks, otherChunks[0]]);
  const verified = await verifySealCollection(resolved.action.texts, reference.publicKey);
  expect(verified.map(group => group.status)).toEqual(["VALID", "INCOMPLETE"]);
});

it("normalizes a later single chunk into the retained collection without a stale text field", () => {
  const result = photoScanCheckpoint({ status: "found", text: chunks[0] }, rejected);
  expect(result).toEqual(collection([...rejected.texts, chunks[0]]));
  expect(result).not.toHaveProperty("text");
});

it.each(["found", "found-multiple"])("keeps genuine progress separate from a rejected single original (%s)", status => {
  const fallback = status === "found" ? { status, text: reference.seals[0] } : collection(reference.seals);
  const partial = collection([chunks[0]]);
  expect(photoScanCheckpoint(partial, fallback)).toBe(partial);
  expect(photoScanCheckpoint(null, fallback)).toBe(fallback);
});

it("keeps the existing complete failure when combining later evidence would exceed the text allowance", () => {
  const oversized = collection(["x".repeat(MAX_PHOTO_PAYLOAD_CHARACTERS)]);
  expect(photoScanCheckpoint(oversized, rejected)).toBe(rejected);
  expect(rejected.texts.reduce((size, text) => size + text.length, 0)).toBeLessThan(MAX_PHOTO_PAYLOAD_CHARACTERS);
});

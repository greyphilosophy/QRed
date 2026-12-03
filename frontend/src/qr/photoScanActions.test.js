import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { qrPayloadBytes, sealString } from "../sealFormat.js";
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

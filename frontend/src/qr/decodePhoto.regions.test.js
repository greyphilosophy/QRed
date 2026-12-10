import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import jpeg from "jpeg-js";
import { expect, it, vi } from "vitest";
import { qredPayloadFromScanResult } from "./qrPayload.js";
import * as qrReader from "./scanQrImage.js";
import { decodePhoto } from "./decodePhoto.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { paleWatermarkRegions, scanWatermarkRegions } from "./watermarkRegionScan.js";

const fixtures = "../tests/fixtures/workshop/";
const expected = JSON.parse(readFileSync(fixtures + "expected.json"));
const publicKey = readFileSync(fixtures + "demo-public-key.txt", "utf8").trim();
const digest = value => createHash("sha256").update(value).digest("hex");
const photo = name => jpeg.decode(readFileSync(`${fixtures}photos/${name}.jpg`), { useTArray: true });

it.each([["statement-1-straight", "statement-1"], ["lot-register-oblique", "lot-register"]])(
  "automatically locates and authenticates every seal in the unchanged %s photo", async (name, record) => {
    const image = photo(name), before = digest(image.data), stages = [], checkpoints = [];
    const result = decodePhoto(image, { returnPayload: true,
      onStage: ({ stage }) => stages.push(stage), onProgress: action => checkpoints.push(action.texts) });
    const seals = result.texts ?? (result.text ? [result.text] : []);
    expect(seals.map(digest).sort()).toEqual(expected[record].sealDigests);
    expect(stages).toContain("watermark-regions");
    expect(stages).not.toContain("general-qr");
    expect(checkpoints.at(-1)?.map(digest).sort()).toEqual(expected[record].sealDigests);
    expect(digest(image.data)).toBe(before);
    await expect(verifyQRedSeals(seals, publicKey)).resolves.toMatchObject({ status: "VALID",
      signature_valid: true, page_hash: expected[record].pageHash });
    await expect(verifyQRedSeals(seals, "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
      .resolves.toMatchObject({ status: "INVALID" });
  }, 70_000);

it("finds the pale seal after moving its pixels away from the fixture's lower-page position", () => {
  const source = photo("statement-1-straight"), width = 1500, height = 1900;
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
  // Only this fixture construction knows the original location. The production
  // detector receives a normal image with the seal now in its upper-right area.
  for (let y = 0; y < 600; y++) {
    const at = ((1590 + y) * source.width + 435) * 4;
    image.data.set(source.data.subarray(at, at + 600 * 4), ((210 + y) * width + 760) * 4);
  }
  const seals = [];
  const results = scanWatermarkRegions(image, { onSeal: seal => seals.push(seal),
    shouldContinue: () => seals.length === 0 });
  expect(results.map(result => digest(result.seal))).toEqual(expected["statement-1"].sealDigests);
  const corner = results[0].code.location.topLeftCorner;
  expect(corner.x).toBeGreaterThan(760);
  expect(corner.y).toBeGreaterThan(210);
  expect(corner.y).toBeLessThan(300);
}, 15_000);

// Discovery may use a preview, but the decoder needs source detail up to
// its 2.5 MP target. A correct payload can still point at the wrong area
// if the crop origin or sampling scale is lost. Overlapping candidates
// must not report the same seal twice.
it("maps a downsampled pale seal back to the photo and checkpoints it once", async () => {
  const source = photo("statement-1-straight"), width = 1800, height = 1800;
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
  const box = { x: 97, y: 173, width: 1601, height: 1603 };
  // Double the existing 600 px patch so a stride of two preserves every sample.
  for (let y = 0; y < 1200; y++) for (let x = 0; x < 1200; x++) {
    const at = ((1590 + Math.floor(y / 2)) * source.width + 435 + Math.floor(x / 2)) * 4;
    image.data.set(source.data.subarray(at, at + 4), ((253 + y) * width + 217 + x) * 4);
  }
  const before = digest(image.data), checkpoints = [];
  const reader = vi.spyOn(qrReader, "scanQrImage");
  try {
    const results = scanWatermarkRegions(image, {
      regions: [box, box], onSeal: seal => checkpoints.push(seal),
      // Finish both real reads, then stop before quadrant fallback.
      shouldContinue: () => reader.mock.results[1]?.type !== "return",
    });
    expect(reader).toHaveBeenCalledTimes(2);
    for (const [pixels, w, h] of reader.mock.calls) {
      expect([w, h]).toEqual([801, 802]);
      expect(pixels.length).toBe(w * h * 4);
    }
    for (const { value } of reader.mock.results) {
      expect(qredPayloadFromScanResult(value)).toBe(checkpoints[0]);
    }
    expect(results.map(result => result.seal)).toEqual(checkpoints);
    expect(checkpoints.map(digest)).toEqual(expected["statement-1"].sealDigests);
    expect(digest(image.data)).toBe(before);
    const corner = results[0].code.location.topLeftCorner;
    expect(Math.abs(corner.x - 276)).toBeLessThan(6);
    expect(Math.abs(corner.y - 316)).toBeLessThan(6);
    await expect(verifyQRedSeals(checkpoints, publicKey)).resolves.toMatchObject({
      status: "VALID", signature_valid: true, page_hash: expected["statement-1"].pageHash,
    });
  } finally {
    reader.mockRestore();
  }
}, 15_000);

// Cancellation while copying a patch must stop before the expensive QR
// read. An empty result alone cannot tell whether the reader ran.
it("stops a pale crop mid-copy without decoding or emitting progress", () => {
  const image = photo("statement-1-straight"), before = digest(image.data);
  const reader = vi.spyOn(qrReader, "scanQrImage"), onSeal = vi.fn();
  let checks = 0;
  try {
    const results = scanWatermarkRegions(image, {
      regions: [{ x: 435, y: 1590, width: 600, height: 600 }],
      shouldContinue: () => ++checks < 5, onSeal,
    });
    expect(checks).toBeGreaterThanOrEqual(5);
    expect(reader).not.toHaveBeenCalled();
    expect(results).toEqual([]);
    expect(onSeal).not.toHaveBeenCalled();
    expect(digest(image.data)).toBe(before);
  } finally {
    reader.mockRestore();
  }
}, 15_000);

// A local bend can displace alignment marks even when the page corners and
// finders still fit. Too narrow a search silently loses one signed part.
it("authenticates all four parts when only the upper-left quadrant bows", async () => {
  const image = photo("lot-register-oblique");
  // Shift the interior of the first symbol by up to nine pixels, tapering
  // to zero at its top and bottom. Leave the sheet outline untouched.
  for (let y = 340; y < 1160; y++) {
    const shift = Math.round(9 * Math.sin(Math.PI * (y - 340) / 820) ** 2);
    const row = y * image.width;
    image.data.copyWithin((row + 200 + shift) * 4, (row + 200) * 4, (row + 980 - shift) * 4);
  }
  const before = digest(image.data), seals = [];
  const results = scanWatermarkRegions(image, { regions: [], onSeal: seal => seals.push(seal),
    shouldContinue: () => seals.length < 4 });
  const record = expected["lot-register"];
  expect(seals.map(digest).sort()).toEqual(record.sealDigests);
  expect(results.map(result => result.seal)).toEqual(seals);
  expect(digest(image.data)).toBe(before);
  await expect(verifyQRedSeals(seals, publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true, page_hash: record.pageHash,
  });
}, 30_000);

it("checkpoints a real quadrant and preserves it when the shared deadline stops later work", async () => {
  const seals = [];
  const results = scanWatermarkRegions(photo("lot-register-oblique"), {
    onSeal: seal => seals.push(seal), shouldContinue: () => seals.length === 0,
  });
  expect(seals).toHaveLength(1);
  expect(results.map(result => result.seal)).toEqual(seals);
  expect(expected["lot-register"].sealDigests).toContain(digest(seals[0]));
  await expect(verifyQRedSeals(seals, publicKey)).resolves.toMatchObject({ status: "INCOMPLETE" });
}, 15_000);

it("rejects blank/solid regions and stops candidate discovery at the shared deadline", () => {
  const image = { width: 640, height: 800, data: new Uint8ClampedArray(640 * 800 * 4).fill(255) };
  expect(paleWatermarkRegions(image)).toEqual([]);
  for (let y = 200; y < 600; y++) for (let x = 120; x < 520; x++) {
    const at = (y * 640 + x) * 4;
    image.data[at] = image.data[at + 1] = image.data[at + 2] = 220;
  }
  expect(paleWatermarkRegions(image)).toEqual([]);
  let checks = 0;
  expect(paleWatermarkRegions(image, { shouldContinue: () => ++checks < 4 })).toEqual([]);
  expect(checks).toBe(4);
  expect(scanWatermarkRegions(image, { shouldContinue: () => false })).toEqual([]);
});

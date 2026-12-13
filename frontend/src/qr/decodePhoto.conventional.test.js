import { readFileSync } from "node:fs";
import QRCode from "qrcode";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { decodePhoto } from "./decodePhoto.js";
import { scanQrImage } from "./scanQrImage.js";
import { qredPayloadFromScanResult } from "./qrPayload.js";
import { verifyQRedSeals } from "../qredVerifier.js";

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=";

it("recovers a dense original footer before wider work even when the cheap whole-page preview misses it", async () => {
  const image = PNG.sync.read(readFileSync("../tests/fixtures/compact-qr/invoice-full-300dpi.png"));
  image.data = new Uint8ClampedArray(image.data);
  const original = image.data.slice();
  expect(image.width * image.height).toBeGreaterThan(10_000_000);
  const preview = scanQrImage(image.data, image.width, image.height, {
    tryRescaling: false, tryWatermark: false, maxAttempts: 2,
    maxScanPixels: 1_500_000, fastResize: true,
  });
  expect(qredPayloadFromScanResult(preview)).toBeNull();
  const stages = [];
  // Browser upload tests exercise the production worker watchdog separately.
  const result = decodePhoto(image, { returnPayload: true, maxDurationMs: 30_000,
    onStage: ({ stage }) => stages.push(stage) });
  expect(stages).toEqual(["footer"]);
  const payloads = result.texts ?? (result.text ? [result.text] : []);
  expect(payloads.length).toBeGreaterThan(0);
  await expect(verifyQRedSeals(payloads, publicKey)).resolves.toMatchObject({
    status: "VALID", content: expect.stringContaining("Approved total: $123.45"),
  });
  await expect(verifyQRedSeals(payloads, "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI="))
    .resolves.toMatchObject({ status: "INVALID" });
  expect(image.data.every((value, index) => value === original[index])).toBe(true);
}, 40_000);

// The same QR occupies more of a cropped footer than of the full page.
// A restrictive area limit can silently send it to a later reader even
// though the final signature still verifies.
it("recovers the cropped invoice in preflight and verifies its signature", async () => {
  const image = PNG.sync.read(readFileSync("../tests/fixtures/compact-qr/invoice-footer-300dpi.png"));
  image.data = new Uint8ClampedArray(image.data);
  const stages = [];
  const result = decodePhoto(image, { returnPayload: true, maxDurationMs: 30_000,
    onStage: ({ stage }) => stages.push(stage) });
  expect(stages).toEqual(["footer"]);
  expect(result.status).toBe("found");
  await expect(verifyQRedSeals([result.text], publicKey)).resolves.toMatchObject({
    status: "VALID", content: expect.stringContaining("Approved total: $123.45"),
  });
}, 40_000);

// A uniform frame offers no QR or PDF417 contrast. Even a very small code
// near the far edge of an otherwise blank frame must still reach the reader.
it("returns normal feedback before running readers on a solid photo", () => {
  const width = 1200, height = 900, data = new Uint8ClampedArray(width * height * 4).fill(245);
  for (const sealOnly of [false, true]) {
    const stages = [];
    const result = decodePhoto({ width, height, data }, { returnPayload: true, sealOnly,
      onStage: event => stages.push(event.stage) });
    expect(result).toMatchObject({ status: "feedback", message: expect.stringContaining(sealOnly ? "Move closer" : "No readable seal") });
    expect(stages).toEqual([]);
  }
});

it("finds a small code in the last corner of a mostly uniform photo", async () => {
  const text = "Fictional storage shelf";
  const code = PNG.sync.read(await QRCode.toBuffer(text, { scale: 4 }));
  const width = 1200, height = 900, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < code.height; y++) {
    const row = code.width * 4;
    data.set(code.data.subarray(y * row, (y + 1) * row), ((height - code.height + y + 1) * width - code.width) * 4);
  }
  expect(decodePhoto({ width, height, data }, { returnPayload: true, sealOnly: true }))
    .toEqual({ status: "found", text });
});

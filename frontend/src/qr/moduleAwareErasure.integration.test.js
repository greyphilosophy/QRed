import { createHash } from "node:crypto";
import QRCode from "qrcode";
import { beforeAll, expect, it } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { encodeChunk, qrPayloadBytes, sealString, sha256 } from "../sealFormat.js";
import { scanAllSealsFromPage } from "../pdf/watermarkPreflight.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { scanQrImage } from "./scanQrImage.js";
import { qredPayloadFromScanResult } from "./qrPayload.js";
import { maskQrCode } from "./maskQrCode.js";

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const wrongKey = "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI";
const content = "Module sampling fixture. ".repeat(20).trimEnd();
const hash = data => createHash("sha256").update(data).digest("hex");
let seal, pieces;

beforeAll(async () => {
  const signed = await createQRedSeals({ publicKey, privateKey, content,
    encodingStrategy: "plaintext", timestamp: "2026-11-04T12:00:00Z" });
  expect(signed.seals).toHaveLength(1);
  seal = signed.seals[0];
  // Two legal transport chunks of the same signed record exercise actual
  // repeated symbol collection; neither expected bytes nor keys guide it.
  const record = qrPayloadBytes(seal), digest = await sha256(record), middle = Math.ceil(record.length / 2);
  pieces = [record.subarray(0, middle), record.subarray(middle)]
    .map((part, index) => sealString(encodeChunk(digest, index, 2, part)));
});

function printedSeal(payload, { tile = 7, turns = 0, obscured = true, ink = 220 } = {}) {
  const qr = QRCode.create([{ data: qrPayloadBytes(payload), mode: "byte" }],
    { version: 20, errorCorrectionLevel: "L", maskPattern: 0 });
  const size = qr.modules.size, margin = 4, width = (size + 2 * margin) * tile;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
    const row = Math.floor(y / tile) - margin, col = Math.floor(x / tile) - margin;
    if (row < 0 || col < 0 || row >= size || col >= size) continue;
    const value = obscured && row >= 30 && row < 36 ? 20 : qr.modules.get(row, col) ? ink : 255;
    const at = (turns ? x * width + width - 1 - y : y * width + x) * 4;
    data[at] = data[at + 1] = data[at + 2] = value;
  }
  return { data, width, height: width };
}

it.each([{ tile: 7, turns: 0 }, { tile: 16, turns: 1 }])(
  "preserves signed opaque-band recovery and source geometry (tile=$tile, turns=$turns)", async options => {
    const image = printedSeal(seal, options), before = hash(image.data);
    const clear = printedSeal(seal, { ...options, obscured: false, ink: 0 });
    // Independently locate the undamaged raster with ordinary jsQR. The new
    // recovery's coordinates must match these in the original image frame.
    const reference = scanQrImage(clear.data, clear.width, clear.height,
      { tryWatermark: false, tryRescaling: false });
    expect(qredPayloadFromScanResult(reference)).toBe(seal);
    const code = scanQrImage(image.data, image.width, image.height,
      { tryRescaling: false, maxAttempts: 3 });
    expect(code).toMatchObject({ erasureRecovered: true, moduleAware: true, version: 20 });
    expect(qredPayloadFromScanResult(code)).toBe(seal);
    expect(code.location).toBeDefined();
    expect(Object.keys(code.location).sort()).toEqual(Object.keys(reference.location).sort());
    for (const [name, point] of Object.entries(reference.location)) {
      expect(Math.abs(code.location[name].x - point.x), name).toBeLessThan(3);
      expect(Math.abs(code.location[name].y - point.y), name).toBeLessThan(3);
    }
    if (options.tile === 16) expect(image.width * image.height).toBeGreaterThan(2_500_000);
    const disposable = new Uint8ClampedArray(image.data);
    expect(maskQrCode(disposable, image.width, image.height, code)).toBe(true);
    expect(disposable.every(value => value === 255)).toBe(true);
    expect(hash(image.data)).toBe(before);
    await expect(verifyQRedSeals([qredPayloadFromScanResult(code)], publicKey))
      .resolves.toMatchObject({ status: "VALID", signature_valid: true, content });
    await expect(verifyQRedSeals([qredPayloadFromScanResult(code)], wrongKey))
      .resolves.toMatchObject({ status: "INVALID" });
  }, 20_000);

it("collects a signed multipart page containing an erasure-recovered symbol", async () => {
  const rasters = pieces.map((part, index) => printedSeal(part,
    index ? { obscured: false, ink: 0 } : {})), gap = 40;
  const width = rasters[0].width * 2 + gap, height = rasters[0].height;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let index = 0; index < rasters.length; index++) {
    const image = rasters[index], x = index * (image.width + gap);
    for (let y = 0; y < height; y++) data.set(
      image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4), (y * width + x) * 4);
  }
  const image = { data, width, height }, before = hash(data), checkpoints = [];
  const result = await scanPdfPage(image, { pageAligned: false, onSeal: value => checkpoints.push(value) });
  const sealingReadable = scanAllSealsFromPage(image, pieces);
  expect({ limited: result.limited, sealCount: result.seals.length, sealingReadable })
    .toEqual({ limited: false, sealCount: 2, sealingReadable: true });
  expect([...result.seals].sort()).toEqual([...pieces].sort());
  expect([...checkpoints].sort()).toEqual([...pieces].sort());
  await expect(verifyQRedSeals(result.seals, publicKey))
    .resolves.toMatchObject({ status: "VALID", signature_valid: true, content });
  expect(hash(data)).toBe(before);
}, 20_000);

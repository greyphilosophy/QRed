import { createHash } from "node:crypto";
import { beforeAll, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { qredPayloadFromScanResult } from "./qrPayload.js";
import * as qrReader from "./scanQrImage.js";
import { decodePhoto } from "./decodePhoto.js";
import { footerQrRegions, scanFooterSeals } from "./footerSealScan.js";

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const content = "Generated footer region regression. ".repeat(160).trimEnd();
let seals, image;
beforeAll(async () => {
  ({ seals } = await createQRedSeals({ content, publicKey,
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
    timestamp: "2026-11-03T12:00:00Z", encodingStrategy: "plaintext", preferFourQrPage: true,
    pageContext: { pageNumber: 1, pageCount: 1 } }));
  expect(seals).toHaveLength(4);
  const symbols = seals.map(createQRedQrSymbol), pitch = 3;
  const cell = Math.max(...symbols.map(symbol => symbol.modules.size)) * pitch + 80;
  image = blankImage(cell * 2 + 100, cell * 2 + 100);
  symbols.forEach(({ modules }, index) => {
    drawSymbol(image, modules, pitch, 50 + index % 2 * cell, 50 + Math.floor(index / 2) * cell);
  });
});

function blankImage(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

function drawSymbol({ data, width }, modules, pitch, left, top) {
  for (let row = 0; row < modules.size; row++) for (let col = 0; col < modules.size; col++) {
    if (!modules.get(row, col)) continue;
    for (let dy = 0; dy < pitch; dy++) for (let dx = 0; dx < pitch; dx++) {
      const i = ((top + row * pitch + dy) * width + left + col * pitch + dx) * 4;
      data[i] = data[i + 1] = data[i + 2] = 20;
    }
  }
}

// A coarse discovery cell can bridge the four-module white gap on a dense
// sheet and merge neighbors into one rejected region.
it("separates six dark regions with only four modules of white between them", () => {
  const { modules } = createQRedQrSymbol(seals[0]);
  const pitch = 2, side = pitch * modules.size, stride = side + 4 * pitch;
  const sheet = blankImage(1200, 1680);
  const origins = Array.from({ length: 6 }, (_, index) => ({
    x: 60 + index % 2 * stride, y: 60 + Math.floor(index / 2) * stride,
  }));
  for (const { x, y } of origins) drawSymbol(sheet, modules, pitch, x, y);

  const regions = footerQrRegions(sheet);
  expect(regions).toHaveLength(6);
  for (const { x, y } of origins) {
    expect(regions.some(box => Math.abs(box.x + box.width / 2 - (x + side / 2)) < 4 * pitch
      && Math.abs(box.y + box.height / 2 - (y + side / 2)) < 4 * pitch)).toBe(true);
  }
});

// Even on a 48 MP photo, bound the decoder's working crop. Keep the
// original pixels for discovery and evidence. A successful decode can
// still point at the wrong place if either scale or crop origin is lost.
it("bounds oversized crops and reports a repeated seal once in photo coordinates", () => {
  const photo = blankImage(1800, 1800);
  const box = { x: 97, y: 173, width: 1601, height: 1603 };
  const { modules } = createQRedQrSymbol(seals[0]);
  const pitch = 6, left = box.x + 120, top = box.y + 80, side = pitch * modules.size;
  drawSymbol(photo, modules, pitch, left, top);
  const hash = () => createHash("sha256").update(photo.data).digest("hex");
  const before = hash(), checkpoints = [];
  const reader = vi.spyOn(qrReader, "scanQrImage");
  try {
    const codes = scanFooterSeals(photo, { regions: [box, box], onSeal: seal => checkpoints.push(seal) });
    expect(codes.map(qredPayloadFromScanResult)).toEqual([seals[0]]);
    expect(checkpoints).toEqual([seals[0]]);
    expect(hash()).toBe(before);
    expect(reader).toHaveBeenCalled();
    for (const [pixels, width, height] of reader.mock.calls) {
      expect(width * height).toBeLessThanOrEqual(2_500_000);
      expect(pixels.length).toBe(width * height * 4);
    }
    const { topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner } = codes[0].location;
    for (const [point, x, y] of [
      [topLeftCorner, left, top], [topRightCorner, left + side, top],
      [bottomLeftCorner, left, top + side], [bottomRightCorner, left + side, top + side],
    ]) {
      expect(Math.abs(point.x - x)).toBeLessThan(pitch);
      expect(Math.abs(point.y - y)).toBeLessThan(pitch);
    }
  } finally {
    reader.mockRestore();
  }
});

// Whole-frame finder triples can span neighboring symbols. Isolate the
// candidates first, then parse and verify the recovered payloads separately.
it("isolates adjacent symbols, preserves original pixels and requires normal signatures", async () => {
  const hash = () => createHash("sha256").update(image.data).digest("hex");
  const before = hash();
  const codes = scanFooterSeals(image);
  const recovered = codes.map(qredPayloadFromScanResult);
  expect(recovered.sort()).toEqual([...seals].sort());
  const action = decodePhoto(image, { returnPayload: true });
  expect(action.status).toBe("found-multiple");
  expect([...action.texts].sort()).toEqual([...seals].sort());
  expect(hash()).toBe(before);
  await expect(verifyQRedSeals(recovered, publicKey)).resolves.toMatchObject({ status: "VALID", content });
  await expect(verifyQRedSeals(recovered, "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
    .resolves.toMatchObject({ status: "INVALID" });
  for (const code of codes) {
    expect(code.location.topLeftCorner.x).toBeGreaterThan(40);
    expect(code.location.topLeftCorner.y).toBeGreaterThan(40);
  }
});

it("stops preprocessing when the shared deadline expires", () => {
  let checks = 0;
  expect(footerQrRegions(image, { shouldContinue: () => ++checks < 4 })).toEqual([]);
  expect(checks).toBe(4);
  expect(scanFooterSeals(image, { shouldContinue: () => false })).toEqual([]);
});

it("does not treat a dark background or blank page as a footer symbol", () => {
  const blank = { width: 800, height: 800, data: new Uint8ClampedArray(800 * 800 * 4) };
  expect(footerQrRegions(blank)).toEqual([]);
  blank.data.fill(255);
  expect(scanFooterSeals(blank)).toEqual([]);
});

it("caps a dense page at eight candidates", () => {
  const width = 1200, height = 1200, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0; i < 12; i++) {
    const left = 50 + i % 4 * 280, top = 50 + Math.floor(i / 4) * 280;
    for (let y = top; y < top + 100; y++) for (let x = left; x < left + 100; x++) {
      const at = (y * width + x) * 4;
      data[at] = data[at + 1] = data[at + 2] = 0;
    }
  }
  expect(footerQrRegions({ data, width, height })).toHaveLength(8);
});

it("can stop while copying a candidate without decoding it", () => {
  let discoveryChecks = 0;
  footerQrRegions(image, { shouldContinue: () => { discoveryChecks++; return true; } });
  let checks = 0;
  expect(scanFooterSeals(image, { shouldContinue: () => ++checks < discoveryChecks + 5 })).toEqual([]);
  expect(checks).toBe(discoveryChecks + 5);
});

it("checkpoints the first footer seal before attempting later candidates", () => {
  const recovered = [];
  const codes = scanFooterSeals(image, {
    onSeal: seal => recovered.push(seal),
    shouldContinue: () => recovered.length === 0,
  });
  expect(recovered).toHaveLength(1);
  expect(codes.map(qredPayloadFromScanResult)).toEqual(recovered);
  expect(seals).toContain(recovered[0]);
});

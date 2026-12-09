import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { createQRedQrSymbol } from "../qredQr.js";
import { verifySealCollection } from "../sealCollection.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { pageWatermarkRegions, scanPageAlignedImage } from "./pageAlignedScan.js";
import { functionMask } from "./qrLowLevel.js";

const fixture = new URL("../../../tests/fixtures/sealing-ocr-browser/", import.meta.url);
const reference = JSON.parse(readFileSync(new URL("expected.json", fixture), "utf8"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

it("recovers the exact signed watermark from Chromium pixels after a visible year rewrite", async () => {
  const bytes = readFileSync(new URL("changed-year-chromium.png", fixture));
  expect(hash(bytes)).toBe(reference.rasterSha256);
  const png = PNG.sync.read(bytes);
  expect([png.width, png.height]).toEqual([reference.width, reference.height]);
  const image = { data: new Uint8ClampedArray(png.data), width: png.width, height: png.height,
    bounds: reference.bounds, scale: reference.scale };
  expect(hash(image.data)).toBe(reference.pixelSha256);

  // Keep a direct guard on the failing sampler so a regression reports its
  // missing payload before the slower, independent finder-based fallback.
  // Native ImageData dimensions are prototype getters. Keep the original
  // pixels and PDF crop metadata when materializing this working view.
  // Exercise the scanner's own materialization, without shared preparation.
  // The ordinary object is the positive control; inherited properties model
  // browser ImageData without requiring a browser constructor in this suite.
  const inherited = Object.assign(Object.create({
    get width() { return image.width; },
    get height() { return image.height; },
    get data() { return image.data; },
  }), { bounds: image.bounds, scale: image.scale });
  expect(Object.keys(inherited)).toEqual(["bounds", "scale"]);
  for (const source of [image, inherited]) {
    const aligned = scanPageAlignedImage(source);
    expect(aligned.map(found => found.seal)).toEqual(reference.seals);
    expect(hash(image.data)).toBe(reference.pixelSha256);
  }

  // This is the complete verifier path at its ordinary allowance. Neither
  // expected payloads nor source text/layout are supplied to the decoder.
  const checkpoints = [];
  const result = await scanPdfPage(image, { onSeal: seal => checkpoints.push(seal) });
  expect(result.limited).toBe(false);
  expect(result.seals).toEqual(reference.seals);
  expect(checkpoints).toEqual(reference.seals);
  const verified = await verifySealCollection(result.seals, reference.publicKey);
  expect(verified).toHaveLength(1);
  expect(verified[0]).toMatchObject({ status: "VALID", signature_valid: true });
  expect(hash(image.data)).toBe(reference.pixelSha256);
}, 15_000);

function softened(image) {
  const { width, height } = image, weights = [1, 4, 6, 4, 1];
  let source = image.data;
  for (const horizontal of [true, false]) {
    const output = new Uint8ClampedArray(source.length).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        let value = 0;
        for (let offset = -2; offset <= 2; offset++) {
          const sx = Math.max(0, Math.min(width - 1, x + (horizontal ? offset : 0)));
          const sy = Math.max(0, Math.min(height - 1, y + (horizontal ? 0 : offset)));
          value += weights[offset + 2] * source[(sy * width + sx) * 4 + c];
        }
        output[at + c] = value / 16;
      }
    }
    source = output;
  }
  return { ...image, data: source };
}

function observedWatermark({ foreground = null, shadow = false, blur = false } = {}) {
  const { modules, version } = createQRedQrSymbol(reference.seals[0]);
  const reserved = functionMask(modules.size, version);
  const width = reference.width, height = reference.height;
  const region = pageWatermarkRegions(1, reference.bounds, { marginPoints: 36 })[0];
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let minimumInk = 255, foregroundPixels = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const gridX = (x / width - region.x) / region.width * modules.size;
    const gridY = (y / height - region.y) / region.height * modules.size;
    const col = Math.floor(gridX), row = Math.floor(gridY);
    const inside = col >= 0 && col < modules.size && row >= 0 && row < modules.size;
    const dark = inside && modules.get(row, col);
    // The dim side's actual watermark ink is below 175. Normalization to
    // the nearby paper must preserve it despite its low absolute luminance.
    const paper = shadow ? 175 + 75 * (1 + Math.tanh((x - .45 * width) / (.04 * width))) / 2 : 255;
    const value = paper * (dark ? .9 : 1);
    if (dark) minimumInk = Math.min(minimumInk, value);
    const at = (y * width + x) * 4;
    data[at] = data[at + 1] = data[at + 2] = value;
    // Exercise gray/colored foreground on genuinely WHITE data modules.
    // These strokes must not become confident dark QR observations. The
    // generator alone knows module contents; optical recovery does not.
    if (foreground && inside && !dark && !reserved[row][col] &&
        row > 20 && row < 80 && col > 20 && col < 80 && gridX - col > .1 && gridX - col < .65) {
      for (let c = 0; c < 3; c++) data[at + c] = paper * foreground[c] / 255;
      foregroundPixels++;
    }
  }
  const image = { data, width, height, bounds: reference.bounds, scale: reference.scale };
  return { image: blur ? softened(image) : image, minimumInk, foregroundPixels };
}

it.each([
  { name: "gray foreground", foreground: [190, 190, 190] },
  { name: "colored foreground", foreground: [220, 145, 195] },
  { name: "nonuniform illumination", shadow: true },
  { name: "nonuniform illumination and blur", shadow: true, blur: true },
])("retains exact recovery with $name", async options => {
  const { image, minimumInk, foregroundPixels } = observedWatermark(options);
  if (options.foreground) expect(foregroundPixels).toBeGreaterThan(50_000);
  if (options.shadow) expect(minimumInk).toBeLessThan(175);
  const before = hash(image.data);
  const found = scanPageAlignedImage(image);
  expect(found.map(value => value.seal)).toEqual(reference.seals);
  const verified = await verifySealCollection(found.map(value => value.seal), reference.publicKey);
  expect(verified).toHaveLength(1);
  expect(verified[0]).toMatchObject({ status: "VALID", signature_valid: true });
  expect(hash(image.data)).toBe(before);
}, 15_000);

function rotateReferenceRaster(image, rotation) {
  const turns = ((rotation % 360) + 360) % 360 / 90;
  const width = turns % 2 ? image.height : image.width;
  const height = turns % 2 ? image.width : image.height;
  const data = new Uint8ClampedArray(image.data.length);
  const at = (x, y) => {
    if (turns === 1) return [image.height - 1 - y, x];
    if (turns === 2) return [image.width - 1 - x, image.height - 1 - y];
    if (turns === 3) return [y, image.width - 1 - x];
    return [x, y];
  };
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const [rx, ry] = at(x, y);
    const from = (y * image.width + x) * 4, to = (ry * width + rx) * 4;
    data[to] = image.data[from];
    data[to + 1] = image.data[from + 1];
    data[to + 2] = image.data[from + 2];
    data[to + 3] = image.data[from + 3];
  }
  return { image: { ...image, width, height, data, rotation }, at };
}

// A PDF reference raster can retain the page's public /Rotate value while
// its crop bounds still describe the unrotated page coordinate system.
// Use that known orientation within the original decode budget, rather
// than silently guessing a different orientation for a known raster.
it.each([0, 90, 180, 270, -90, 450])("recovers a bounded reference raster at public rotation %i", async rotation => {
  const original = observedWatermark().image;
  const originalBefore = hash(original.data);
  const { image, at } = rotateReferenceRaster(original, rotation);
  const before = hash(image.data);
  const checkpoints = [];
  const options = { fullPageOnly: true, maxAttempts: 4 };
  const found = scanPageAlignedImage(image, { ...options, onSeal: seal => checkpoints.push(seal) });
  expect(found.map(value => value.seal)).toEqual(reference.seals);
  expect(checkpoints).toEqual(reference.seals);
  const region = pageWatermarkRegions(1, original.bounds, { marginPoints: 36 })[0];
  const [left, top] = at((original.width - 1) * region.x, (original.height - 1) * region.y);
  const [right, bottom] = at((original.width - 1) * (region.x + region.width),
    (original.height - 1) * (region.y + region.height));
  const location = found[0].code.location;
  expect(location.topLeftCorner.x).toBeCloseTo(left, 5);
  expect(location.topLeftCorner.y).toBeCloseTo(top, 5);
  expect(location.bottomRightCorner.x).toBeCloseTo(right, 5);
  expect(location.bottomRightCorner.y).toBeCloseTo(bottom, 5);
  const verified = await verifySealCollection(found.map(value => value.seal), reference.publicKey);
  expect(verified).toHaveLength(1);
  expect(verified[0]).toMatchObject({ status: "VALID", signature_valid: true });
  if (rotation === 90) {
    const rejectedCheckpoints = [];
    const wrong = scanPageAlignedImage({ ...image, rotation: 0 }, {
      ...options, onSeal: seal => rejectedCheckpoints.push(seal),
    });
    expect(wrong).toEqual([]);
    expect(rejectedCheckpoints).toEqual([]);
  }
  expect(hash(image.data)).toBe(before);
  expect(hash(original.data)).toBe(originalBefore);
}, 15_000);

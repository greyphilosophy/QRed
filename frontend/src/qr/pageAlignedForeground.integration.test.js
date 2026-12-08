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

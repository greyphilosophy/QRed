import { PNG } from "pngjs";
import QRCode from "qrcode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeChunk, qrPayloadBytes, sealString } from "../sealFormat.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { locatePaper, pageHomography } from "../qr/paperGeometry.js";
import { simulatePalePrint, simulatePrintPhoto, scanAllSealsFromPage, scanFramedSealFromPage } from "./watermarkPreflight.js";

vi.mock("../qr/scanQrImage.js", { spy: true });

// Exercise the real transport parser with fictional chunks. Discovery does
// not establish the authenticity of a reassembled record.
const chunk = (index, count = 2, byte = index) =>
  sealString(encodeChunk(new Uint8Array(32).fill(23), index, count, Uint8Array.of(byte)));
const first = chunk(0), second = chunk(1);

const position = { topLeftCorner: { x: 3, y: 3 }, topRightCorner: { x: 10, y: 3 },
  bottomRightCorner: { x: 10, y: 10 }, bottomLeftCorner: { x: 3, y: 10 } };
const detected = (seal, location = position) => ({
  data: "QRED.ORG", binaryData: Array.from(qrPayloadBytes(seal)), location,
});
const photo = () => ({ width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4).fill(255) });

beforeEach(() => vi.resetAllMocks());

describe("watermark preflight with rendered QR pixels", () => {
  it("simulates faint ink, dark overprint, varying light and skew without exposing PDF geometry", () => {
    const width = 400, height = 500, data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width / 2; x++) {
      const offset = (y * width + x) * 4;
      data.fill(y < 50 && x < 50 ? 0 : 230, offset, offset + 3);
    }
    const image = { data, width, height, scale: 2, bounds: { x: 0, y: 0, width: 200, height: 250 } };
    const clean = data.slice(), shot = simulatePalePrint(image);
    expect(Object.keys(shot).sort()).toEqual(["data", "height", "width"]);
    const quad = locatePaper(shot), map = pageHomography(quad);
    expect(quad[3].x - quad[0].x).toBeGreaterThan(5);
    const patch = (u, v) => {
      const { x, y } = map(u, v);
      const values = [];
      for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++)
        values.push(shot.data[4 * ((Math.round(y) + dy) * shot.width + Math.round(x) + dx)]);
      return { mean: values.reduce((a, b) => a + b) / values.length, range: Math.max(...values) - Math.min(...values) };
    };
    const light = patch(.6, .5), contrast = light.mean - patch(.4, .5).mean;
    expect(contrast).toBeGreaterThan(6);
    expect(contrast).toBeLessThan(12);
    expect(light.range).toBeGreaterThanOrEqual(3);
    expect(light.mean - patch(.95, .05).mean).toBeGreaterThan(25);
    expect(patch(.05, .05).mean).toBeLessThan(5);
    const custom = simulatePalePrint(image, { framed: false });
    expect(custom).toMatchObject({ width, height, bounds: image.bounds, scale: image.scale });
    expect(custom.data[(250 * width + 240) * 4] - custom.data[(250 * width + 160) * 4]).toBeLessThan(15);
    expect(data.every((value, index) => value === clean[index])).toBe(true);
  });

  it("discovers the printed bytes and rejects a different chunk at the same index", async () => {
    const png = await QRCode.toBuffer([{ data: qrPayloadBytes(first), mode: "byte" }], { scale: 5 });
    const { data, width, height } = PNG.sync.read(png);
    const image = { data: new Uint8ClampedArray(data), width, height };
    expect(scanAllSealsFromPage(image, [first])).toBe(true);
    expect(scanAllSealsFromPage(image, [chunk(0, 2, 99)])).toBe(false);
    expect(image.data).toEqual(new Uint8ClampedArray(data));
  });
});

describe("watermark sealing preflight controls with a scripted scanner", () => {
  it("requires discovery and the exact payload, not just a visible QR string", () => {
    // The printed QRED.ORG label and even a valid chunk with the same
    // index cannot stand in for the exact bytes the sealer just printed.
    scanQrImage.mockReturnValue({ data: "QRED.ORG", location: position });
    expect(scanAllSealsFromPage(photo(), [first])).toBe(false);
    scanQrImage.mockReturnValue(detected(chunk(0, 2, 99)));
    expect(scanAllSealsFromPage(photo(), [first])).toBe(false);
    scanQrImage.mockReturnValue(detected(first));
    expect(scanAllSealsFromPage(photo(), [first])).toBe(true);
  });

  it("ignores the first-page navigation QR without ignoring the signed watermark", () => {
    const width = 80, height = 80;
    const image = { width, height, scale: 1, bounds: { x: 0, y: 0, width, height },
      data: new Uint8ClampedArray(width * height * 4).fill(190) };
    const entry = { x: 55, y: 5, width: 15, height: 15 };
    // The dark navigation link can monopolize the limited attempts and
    // falsely force a footer on page one. Mask it only on a disposable copy.
    for (let y = 60; y < 75; y++) for (let x = 55; x < 70; x++) {
      const offset = (y * width + x) * 4;
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = 0;
    }
    const original = image.data.slice();
    scanQrImage.mockImplementation(pixels => {
      const entryPixel = (65 * width + 60) * 4;
      return pixels[entryPixel] < 128
        ? { data: "https://qred.org/", location: position }
        : detected(first);
    });
    expect(scanAllSealsFromPage(image, [first])).toBe(false);
    expect(scanAllSealsFromPage(image, [first], { entry })).toBe(true);
    expect(image.data).toEqual(original); // Never modify the sealed image.
    const scanned = vi.mocked(scanQrImage).mock.calls.at(-1)[0];
    expect(scanned[(65 * width + 60) * 4]).toBe(255);
    const expected = original.slice();
    for (let y = 58; y < 77; y++) expected.fill(255, (y * width + 53) * 4, (y * width + 72) * 4);
    expect(scanned).toEqual(expected);
  });

  it("accepts a camera-framed signed watermark that a full-page scan misses", () => {
    const width = 220, height = 220, scale = 2;
    const image = { width, height, scale, bounds: { x: 10, y: 20, width: 110, height: 110 },
      data: new Uint8ClampedArray(width * height * 4).fill(190) };
    const box = { x: 40, y: 45, width: 55, height: 55 };
    const entry = { x: 88, y: 40, width: 18, height: 18 };
    // Frame with surrounding paper so the scanner must locate the seal
    // itself. Rebase the navigation mask to this crop, leaving nearby ink
    // and the original page intact even with a nonzero PDF origin.
    for (let y = 144; y < 180; y++) for (let x = 156; x < 192; x++) {
      const i = (y * width + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 0;
    }
    const untouched = image.data.slice();
    scanQrImage.mockImplementation((pixels, w, h) => {
      if (w === width && h === height) return null; // Whole-sheet locator fails.
      const cx = Math.floor(w * 0.79), cy = Math.floor(h * 0.75);
      return pixels[(cy * w + cx) * 4] > 240
        ? detected(first)
        : { data: "https://qred.org/" };
    });
    expect(scanAllSealsFromPage(image, [first], { entry })).toBe(false);
    expect(scanFramedSealFromPage(image, box, first)).toBe(false);
    expect(scanFramedSealFromPage(image, box, first, { entry })).toBe(true);
    expect(scanFramedSealFromPage(image, box, second, { entry })).toBe(false);
    expect(image.data).toEqual(untouched);
    const [pixels, w, h, options] = scanQrImage.mock.calls.at(-1);
    // Crop starts at (24, 24) pixels. Include two pixels of edge padding.
    expect([w, h]).toEqual([182, 182]);
    const at = (x, y) => pixels[(y * w + x) * 4];
    expect([at(130, 118), at(169, 157)]).toEqual([255, 255]);
    expect([at(129, 118), at(170, 157), at(130, 117), at(169, 158)]).toEqual([190, 190, 190, 190]);
    expect(w).toBeGreaterThan(box.width * scale);
    expect(h).toBeGreaterThan(box.height * scale);
    expect(options).toEqual({ tryRescaling: false, maxAttempts: 3 });
  });

  it("requires every part of a multi-code page without using layout hints", () => {
    scanQrImage.mockReturnValueOnce(detected(first))
      .mockReturnValueOnce(detected(second));
    expect(scanAllSealsFromPage(photo(), [first, second])).toBe(true);
    expect(scanQrImage).toHaveBeenCalledTimes(2);
  });

  it("fails closed when later codes are not independently discoverable", () => {
    scanQrImage.mockReturnValueOnce(detected(first)).mockReturnValue(null);
    expect(scanAllSealsFromPage(photo(), [first, second])).toBe(false);
  });

  it("obscures only the measured symbol before looking for another seal", () => {
    // Expected layout coordinates would give discovery an answer key.
    // A skewed, unrelated QR can be anywhere, with a different corner
    // setting each extreme. Overmasking it can erase the next seal.
    const width = 48, height = 40;
    const image = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(37) };
    const location = {
      topLeftCorner: { x: 17, y: 10.5 }, topRightCorner: { x: 30.5, y: 14 },
      bottomRightCorner: { x: 27, y: 28.5 }, bottomLeftCorner: { x: 12.5, y: 25 },
    };
    const expected = image.data.slice();
    for (let y = 2; y < 37; y++) expected.fill(255, (y * width + 4) * 4, (y * width + 39) * 4);
    scanQrImage.mockReturnValueOnce(detected(second, location)).mockReturnValueOnce(detected(first));
    expect(scanAllSealsFromPage(image, [first])).toBe(true);
    expect(scanQrImage).toHaveBeenNthCalledWith(2, expected, width, height,
      { tryRescaling: false, maxAttempts: 3 });
    expect(image.data.every(byte => byte === 37)).toBe(true);
  });

  it("stops if an unrelated code cannot be masked safely", () => {
    for (const location of [null, { ...position, bottomLeftCorner: { x: NaN, y: 10 } }]) {
      scanQrImage.mockReset().mockReturnValueOnce(detected(second, location)).mockReturnValueOnce(detected(first));
      expect(scanAllSealsFromPage(photo(), [first])).toBe(false);
      expect(scanQrImage).toHaveBeenCalledTimes(1);
    }
  });

  it("cannot count one discovered symbol twice", () => {
    scanQrImage.mockReturnValue(detected(first));
    expect(scanAllSealsFromPage(photo(), [first, first])).toBe(false);
    expect(scanQrImage).not.toHaveBeenCalled();
    expect(scanAllSealsFromPage(photo(), [first, second])).toBe(false);
  });

  it.each([[1, 3], [7, 8]])("bounds discovery for %i expected symbols at %i attempts", (count, limit) => {
    // Skip unrelated codes without letting a crowded sheet stall sealing.
    // A final required part just beyond the budget must still fail closed.
    const seals = Array.from({ length: count }, (_, index) => chunk(index, Math.max(2, count)));
    for (const extra of [0, 1]) {
      scanQrImage.mockReset();
      for (let i = 0; i < limit - count + extra; i++) {
        scanQrImage.mockReturnValueOnce({ data: "unrelated", location: position });
      }
      for (const seal of seals) scanQrImage.mockReturnValueOnce(detected(seal));
      expect(scanAllSealsFromPage(photo(), seals)).toBe(extra === 0);
      expect(scanQrImage).toHaveBeenCalledTimes(limit);
    }
  });

  it("adds modest photo shading and softening without modifying the clean render", () => {
    const image = photo();
    image.data.fill(255);
    image.data[0] = image.data[1] = image.data[2] = 215;
    const result = simulatePrintPhoto(image);
    expect(result.data).not.toBe(image.data);
    expect(result.data[0]).toBeGreaterThan(215);
    expect(result.data[(19 * 20 + 19) * 4]).toBeLessThan(255);
    expect(image.data[0]).toBe(215);
    expect(result.data[3]).toBe(255);
  });
});

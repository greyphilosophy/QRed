import { readFileSync } from "node:fs";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { PNG } from "pngjs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { scanQrImage } from "../qr/scanQrImage.js";
import { confirmNavigationInk } from "./photoNavigationInk.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";

const fixture = new URL("../../../tests/fixtures/sealing-ocr-browser/changed-year-chromium.png", import.meta.url);
let pixels, decoded, code;
beforeAll(() => {
  pixels = PNG.sync.read(readFileSync(fixture));
  decoded = scanQrImage(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height,
    { tryRescaling: false, tryWatermark: false, maxAttempts: 1 });
  expect(decoded).toMatchObject({ data: "HTTPS://QRED.ORG", version: 1 });
  const points = ["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"].map(key => decoded.location[key]);
  code = { kind: "navigation", x0: Math.min(...points.map(p => p.x)), x1: Math.max(...points.map(p => p.x)),
    y0: Math.min(...points.map(p => p.y)), y1: Math.max(...points.map(p => p.y)), symbol: decoded };
});
afterEach(() => vi.unstubAllGlobals());

function page() {
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const canvas = createCanvas(pixels.width, pixels.height);
  canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
  return canvas;
}
const options = { pageNumber: 1 };
const word = (text, bbox) => ({ text, confidence: 95, bbox });
const qrWords = () => [word("oe", { x0: 1020, y0: 1390, x1: 1072, y1: 1442 }),
  word("[3", { x0: 1020, y0: 1425, x1: 1065, y1: 1442 })];
const body = () => word("Friday", { x0: 100, y0: 100, x1: 180, y1: 120 });
const review = (canvas, words, codes, expected = "Friday") => createReviewItems(comparePageReading(expected,
  { words: [body(), ...words], codes }, canvas, undefined, options));

it("accounts for QR-shaped OCR only after optical decoding and exact original-pixel agreement", () => {
  const canvas = page(), original = canvas.toBuffer("image/png");
  const codes = confirmNavigationInk(canvas, [code], options);
  expect(codes[0].confirmedNavigationInk).toBeDefined();
  expect(review(canvas, qrWords(), codes)).toEqual([]);
  expect(review(canvas, qrWords(), [code])).toHaveLength(1);
  expect(canvas.toBuffer("image/png")).toEqual(original);
});

it.each([
  { name: "minus in a light module", x: 1024, y: 1394, width: 7, height: 1, color: "black" },
  { name: "faint single pixel in a light module", x: 1025, y: 1394, width: 1, height: 1, color: "rgb(254,254,254)" },
  { name: "colored single pixel in a light module", x: 1025, y: 1394, width: 1, height: 1, color: "rgb(254,255,255)" },
  { name: "minus in the quiet zone", x: 1012, y: 1415, width: 5, height: 1, color: "black" },
  { name: "faint single pixel in the quiet zone", x: 1013, y: 1415, width: 1, height: 1, color: "rgb(254,254,254)" },
])("retains review for a $name without averaging module colors", edit => {
  const canvas = page(), context = canvas.getContext("2d");
  expect([...context.getImageData(edit.x, edit.y, 1, 1).data]).toEqual([255, 255, 255, 255]);
  context.fillStyle = edit.color; context.fillRect(edit.x, edit.y, edit.width, edit.height);
  const codes = confirmNavigationInk(canvas, [code], options);
  expect(codes[0].confirmedNavigationInk).toBeUndefined();
  expect(review(canvas, qrWords(), codes)).toHaveLength(1);
});

it.each(["2", "not"])("retains added %s in the quiet zone even if the QR still decodes", text => {
  const canvas = page(), context = canvas.getContext("2d");
  expect(confirmNavigationInk(canvas, [code], options)[0].confirmedNavigationInk).toBeDefined();
  // Render deterministic 3x5 glyphs. A host-font fillText call can draw no
  // useful ink on a runner; the negative control must first prove its edit.
  const glyphs = { 2: ["111", "001", "111", "100", "111"], n: ["000", "110", "101", "101", "101"],
    o: ["000", "111", "101", "101", "111"], t: ["010", "111", "010", "010", "011"] };
  const footprint = { x: 1010, y: 1380, size: 72 }, x = 1035, y = 1446;
  const original = context.getImageData(footprint.x, footprint.y, footprint.size, footprint.size).data;
  const strokeIndices = [];
  context.fillStyle = "black";
  [...text].forEach((letter, letterIndex) => glyphs[letter].forEach((row, dy) => [...row].forEach((ink, dx) => {
    if (ink !== "1") return;
    const px = x + letterIndex * 4 + dx, py = y + dy;
    // All glyph strokes are below the modules, inside the checked quiet zone.
    expect(px).toBeGreaterThanOrEqual(footprint.x);
    expect(px).toBeLessThan(footprint.x + footprint.size);
    expect(py).toBeGreaterThan(code.y1);
    expect(py).toBeLessThan(footprint.y + footprint.size);
    const index = (py - footprint.y) * footprint.size + px - footprint.x;
    expect([...original.slice(index * 4, index * 4 + 4)]).toEqual([255, 255, 255, 255]);
    strokeIndices.push(index);
    context.fillRect(px, py, 1, 1);
  })));
  const changed = context.getImageData(footprint.x, footprint.y, footprint.size, footprint.size).data;
  const changedIndices = [];
  for (let index = 0; index < footprint.size * footprint.size; index++) {
    if ([0, 1, 2, 3].some(channel => changed[index * 4 + channel] !== original[index * 4 + channel])) changedIndices.push(index);
  }
  expect(strokeIndices.length).toBeGreaterThan(0);
  expect(changedIndices).toEqual(strokeIndices.sort((a, b) => a - b));
  const edited = context.getImageData(0, 0, canvas.width, canvas.height);
  expect(scanQrImage(edited.data, edited.width, edited.height,
    { tryRescaling: false, tryWatermark: false, maxAttempts: 1 })?.data).toBe("HTTPS://QRED.ORG");
  expect(confirmNavigationInk(canvas, [code], options)[0].confirmedNavigationInk).toBeUndefined();
});

it("keeps extra words beside a proven QR and missing signed wording covered by it", () => {
  const canvas = page(), codes = confirmNavigationInk(canvas, [code], options);
  const extra = word("not", { x0: 1085, y0: 1410, x1: 1110, y1: 1423 });
  const extraItems = review(canvas, [...qrWords(), extra], codes);
  expect(extraItems.map(item => item.difference.observed)).toEqual(["not"]);
  const missing = review(canvas, qrWords(), codes, "Friday 2037");
  expect(missing.some(item => item.difference.expected === "2037")).toBe(true);
  const overshoot = word("Paid", { x0: 1017, y0: 1400, x1: 1060, y1: 1420 });
  expect(review(canvas, [overshoot], codes)).toHaveLength(1);
});

it("declines malformed, oversized, duplicate or undecoded symbols without unbounded pixel work", () => {
  const canvas = page(), context = canvas.getContext("2d"), read = vi.spyOn(context, "getImageData");
  for (const candidate of [{ ...code, symbol: undefined }, { ...code, symbol: { ...decoded, data: "EXAMPLE.ORG" } },
    { ...code, symbol: { ...decoded, location: {} } }, { ...code, symbol: { ...decoded,
      location: { ...decoded.location, topRightCorner: { x: 1000000, y: 1390 } } } }]) {
    expect(confirmNavigationInk(canvas, [candidate], options)[0].confirmedNavigationInk).toBeUndefined();
  }
  expect(confirmNavigationInk(canvas, [code, code], options)).toEqual([code, code]);
  expect(confirmNavigationInk(canvas, [code], { pageNumber: 2 })).toEqual([code]);
  expect(read).not.toHaveBeenCalled();
  const signal = AbortSignal.abort();
  expect(() => confirmNavigationInk(canvas, [code], { ...options, signal })).toThrow();
});

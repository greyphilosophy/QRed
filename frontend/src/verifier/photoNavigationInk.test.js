import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { createWorker } from "tesseract.js";
import { createPhotoOcrReader } from "./photoOcr.js";
import { preparePhotoReadingPixels } from "./photoReadingPixels.js";
import { adaptCanvasOcrWorker } from "./testSupport/sealingOcrTrace.js";
import { createCanvas, ImageData, Path2D } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PNG } from "pngjs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { encodePageEvidence } from "../pageEvidence.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { stampWatermarks } from "../pdf/watermark.js";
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

// A decoded URL alone does not establish that nearby OCR is QR artwork. This
// proof starts AFTER optical decoding, then checks retained original pixels,
// not the contrast copy. Exact equality includes all light modules and the
// four-module quiet zone, so even a one-level faint addition prevents proof.
it("accounts for QR-shaped OCR only after optical decoding and exact original-pixel agreement", () => {
  const canvas = page(), original = canvas.toBuffer("image/png");
  const codes = confirmNavigationInk(canvas, [code], options);
  expect(codes[0].confirmedNavigationInk).toBeDefined();
  expect(review(canvas, qrWords(), codes)).toEqual([]);
  expect(review(canvas, qrWords(), [code])).toHaveLength(1);
  expect(canvas.toBuffer("image/png")).toEqual(original);
});

// The exact comparison includes the quiet zone. OCR boxes may extend
// beyond the modules into that proved white space; retain precisely the
// complete checked square, without extending to the surrounding panel.
it("accounts for invented OCR boxes extending into the exactly verified quiet zone", () => {
  const canvas = page(), original = canvas.toBuffer("image/png");
  const codes = confirmNavigationInk(canvas, [code], options);
  const proof = codes[0].confirmedNavigationInk, size = code.x1 - code.x0;
  expect(proof).toEqual({ x0: 1010, y0: 1380, x1: 1082, y1: 1452 });
  const artifact = word("w~", { x0: code.x0 - size * .1, y0: code.y0 - size * .08,
    x1: code.x1 + size * .08, y1: code.y1 + size * .07 });
  expect(artifact.bbox.x0).toBeGreaterThan(proof.x0);
  expect(artifact.bbox.y0).toBeGreaterThan(proof.y0);
  expect(artifact.bbox.x1).toBeLessThan(proof.x1);
  expect(artifact.bbox.y1).toBeLessThan(proof.y1);
  expect(review(canvas, [artifact], [code])).toHaveLength(1);
  expect(review(canvas, [artifact], codes)).toEqual([]);
  expect(canvas.toBuffer("image/png")).toEqual(original);
});

it.each([
  { name: "green-only change", x: 1025, y: 1394, width: 1, height: 1, color: "rgb(255,254,255)" },
  { name: "blue-only change", x: 1025, y: 1394, width: 1, height: 1, color: "rgb(255,255,254)" },
  { name: "change in the final row", x: 1040, y: 1451, width: 1, height: 1, color: "black" },
  { name: "change in the final column", x: 1081, y: 1410, width: 1, height: 1, color: "black" },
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
  const proof = codes[0].confirmedNavigationInk;
  const overshoot = word("Paid", { x0: proof.x0 - 1, y0: 1400, x1: 1060, y1: 1420 });
  expect(review(canvas, [overshoot], codes)).toHaveLength(1);
});

it("keeps an actual outside stroke reviewable even when every QR and quiet-zone pixel still matches", () => {
  const canvas = page(), context = canvas.getContext("2d");
  const initial = confirmNavigationInk(canvas, [code], options), proof = initial[0].confirmedNavigationInk;
  const x = proof.x0 - 2, y = Math.ceil(code.y0 + 12);
  expect([...context.getImageData(x, y, 1, 1).data]).toEqual([255, 255, 255, 255]);
  context.fillStyle = "black"; context.fillRect(x, y, 1, 8);
  expect([...context.getImageData(x, y, 1, 1).data]).toEqual([0, 0, 0, 255]);
  const codes = confirmNavigationInk(canvas, [code], options);
  expect(codes[0].confirmedNavigationInk).toEqual(proof);
  const crossing = word("|", { x0: x, y0: y, x1: code.x1 - 4, y1: y + 8 });
  expect(review(canvas, [crossing], codes).map(item => item.difference.observed)).toEqual(["|"]);
});

it("keeps a signed row reviewable when a freshly rendered navigation panel covers its original text", async () => {
  const width = 300, height = 400, scale = 2;
  const pdf = await PDFDocument.create(), sourcePage = pdf.addPage([width, height]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const rows = [
    { text: "Upper reference line", x: 30, y: 350, size: 10 },
    { text: "Independent middle line", x: 30, y: 230, size: 10 },
    { text: "Hold 73", x: 190, y: 130, size: 8 },
    { text: "Lower reference line", x: 30, y: 40, size: 10 },
  ];
  const lines = rows.map(row => {
    sourcePage.drawText(row.text, { x: row.x, y: row.y, size: row.size, font });
    return { x: row.x / width, y: (height - row.y - row.size) / height,
      width: font.widthOfTextAtSize(row.text, row.size) / width, height: row.size / height };
  });
  const content = rows.map(row => row.text).join("\n");
  const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
  const signed = await createQRedSeals({ content, publicKey,
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
    timestamp: "2026-11-01T00:00:00Z", pageContext: { pageNumber: 1, pageCount: 1 },
    pageEvidence: encodePageEvidence({ text: content, width, height, layout: { mode: 3, lines } }) });
  const reference = await verifyQRedSeals(signed.seals, publicKey);
  expect(reference).toMatchObject({ status: "VALID", signature_valid: true, metadata_authenticated: true, content });
  const raster = bytes => withPdfDocument(new Blob([bytes], { type: "application/pdf" }),
    document => renderPdfPage(document, 1, scale));
  const sourceBytes = await pdf.save(), before = await raster(sourceBytes);
  // Deliberately bypass placement: this simulates a copied panel covering text.
  const covered = await PDFDocument.load(sourceBytes);
  await stampWatermarks(covered, [{ boxes: [], entry: { x: 180, y: 100, width: 70, height: 52 } }], [{ seals: [] }]);
  const image = await raster(await covered.save());
  const target = lines[2], left = Math.floor(target.x * image.width), top = Math.floor(target.y * image.height);
  const right = Math.ceil((target.x + target.width) * image.width), bottom = Math.ceil((target.y + target.height) * image.height);
  let erasedPixels = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = (y * image.width + x) * 4;
    if (before.data[i] < 128 && image.data[i] === 255) erasedPixels++;
  }
  expect(erasedPixels).toBeGreaterThan(0);
  const observed = scanQrImage(image.data, image.width, image.height,
    { tryRescaling: false, tryWatermark: false, maxAttempts: 1 });
  expect(observed).toMatchObject({ data: "HTTPS://QRED.ORG", version: 1 });
  const points = ["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"].map(key => observed.location[key]);
  const navigation = { kind: "navigation", symbol: observed,
    x0: Math.min(...points.map(p => p.x)), y0: Math.min(...points.map(p => p.y)),
    x1: Math.max(...points.map(p => p.x)), y1: Math.max(...points.map(p => p.y)) };
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  const codes = confirmNavigationInk(canvas, [navigation], options);
  expect(codes[0].confirmedNavigationInk).toBeDefined();
  // Controlled word observations isolate the comparison contract without OCR.
  const words = rows.flatMap((row, index) => {
    if (index === 2) return [];
    let x = row.x;
    return row.text.split(" ").map(text => {
      const tokenWidth = font.widthOfTextAtSize(text, row.size);
      const item = { ...word(text, { x0: x * scale, y0: (height - row.y - row.size) * scale,
        x1: (x + tokenWidth) * scale, y1: (height - row.y) * scale }), lineId: index };
      x += tokenWidth + font.widthOfTextAtSize(" ", row.size);
      return item;
    });
  });
  words.push(word("o~", { x0: navigation.x0, y0: navigation.y0, x1: navigation.x1, y1: navigation.y1 }));
  const corners = [{ x: 0, y: 0 }, { x: image.width, y: 0 },
    { x: image.width, y: image.height }, { x: 0, y: image.height }];
  const comparison = comparePageReading(reference.content, { words, codes, corners }, canvas, reference.evidence, options);
  expect(comparison).toMatchObject({ status: "differences", lineAware: true, markings: [] });
  const missing = createReviewItems(comparison).find(item => item.difference.expected === "Hold 73");
  expect(missing?.difference.observed).toBe("");
  expect(missing.difference.boxes.some(box => box.x0 < right && box.x1 > left && box.y0 < bottom && box.y1 > top)).toBe(true);
});

it("declines malformed, oversized, duplicate or undecoded symbols without unbounded pixel work", () => {
  const canvas = page(), context = canvas.getContext("2d"), read = vi.spyOn(context, "getImageData");
  for (const candidate of [{ ...code, symbol: { ...decoded, version: 2 } }, { ...code, symbol: undefined }, { ...code, symbol: { ...decoded, data: "EXAMPLE.ORG" } },
    { ...code, symbol: { ...decoded, location: {} } }, { ...code, symbol: { ...decoded,
      location: { ...decoded.location, topRightCorner: { x: 1000000, y: 1390 } } } }]) {
    expect(confirmNavigationInk(canvas, [candidate], options)[0].confirmedNavigationInk).toBeUndefined();
  }
  expect(confirmNavigationInk(canvas, [code, code], options)).toEqual([code, code]);
  expect(confirmNavigationInk(canvas, [code], { pageNumber: 2 })).toEqual([code]);
  expect(read).not.toHaveBeenCalled();
  const signal = AbortSignal.abort();
  expect(() => confirmNavigationInk(canvas, [code], { ...options, signal })).toThrow(signal.reason);
  expect(read).not.toHaveBeenCalled();
});

function offlineReader() {
  vi.stubGlobal("ImageData", ImageData);
  const langPath = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  return createPhotoOcrReader(async (language, mode) =>
    adaptCanvasOcrWorker(await createWorker(language, mode, { langPath, cacheMethod: "none" })), source => {
    const copy = source.getContext("2d").getImageData(0, 0, source.width, source.height);
    const { image, codes, corners } = preparePhotoReadingPixels(copy);
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    return { canvas, codes, corners };
  });
}

// A page-wide threshold can turn pale watermark modules into letters.
// This strip has only paper and watermark, with no printed words.
it("reads no words from a watermark-only strip", async () => {
  const strip = createCanvas(pixels.width, 60), context = strip.getContext("2d");
  context.drawImage(page(), 0, 1080, pixels.width, 60, 0, 0, pixels.width, 60);
  const data = context.getImageData(0, 0, strip.width, strip.height).data;
  expect(data.reduce((min, value) => Math.min(min, value), 255)).toBe(230);
  const reader = offlineReader();
  try {
    const result = await reader.read(strip, undefined, options);
    expect(result.words).toEqual([]);
  } finally { reader.dispose(); }
}, 20000);

// The default Sauvola factor can discard a light-gray addition beside a
// watermark. Require the first local adaptive pass on original pixels to
// find it independently, before the signed text enters the comparison.
it("localizes a faint VOID on the first pass without losing the changed year", async () => {
  const { seals, publicKey } = JSON.parse(readFileSync(new URL("expected.json", fixture), "utf8"));
  const reference = await verifyQRedSeals(seals, publicKey);
  expect(reference).toMatchObject({ status: "VALID", signature_valid: true });
  const canvas = page(), context = canvas.getContext("2d");
  // Fixed glyph outlines keep the pixels independent of installed fonts.
  context.fillStyle = "rgb(175,175,175)";
  context.fill(new Path2D("M430 1278h7l6 19 6-19h7l-9 26h-8Z " +
    "M457 1291a13 14 0 1 0 26 0a13 14 0 1 0-26 0 M464 1291a6 9 0 1 0 12 0a6 9 0 1 0-12 0 " +
    "M488 1278h7v26h-7Z M501 1278h10q15 0 15 13t-15 13h-10Z M508 1283h3q8 0 8 8t-8 8h-3Z"), "evenodd");
  const reader = offlineReader();
  try {
    const result = await reader.read(canvas, undefined, options);
    expect(result.contrastAssisted).toBe(false);
    const added = result.words.find(word => word.text === "VOID");
    expect(added?.lineId).toMatch(/^1:/);
    expect(added.bbox).toEqual({ x0: 430, y0: 1277, x1: 526, y1: 1305 });
    const items = createReviewItems(comparePageReading(reference.content, result, canvas, reference.evidence, options));
    expect(items.map(item => item.difference)).toContainEqual(expect.objectContaining({
      expected: "", observed: "VOID", boxes: [added.bbox],
    }));
    expect(items.some(({ difference }) => difference.expected === "2037" && difference.observed === "2032")).toBe(true);
  } finally { reader.dispose(); }
}, 30000);

// Contrast preparation can erase a faint edit. Only the retained image
// can establish that every pixel of the navigation tile is accounted for.
it("carries original-pixel navigation proof through the offline OCR reader", async () => {
  const { seals, publicKey } = JSON.parse(readFileSync(new URL("expected.json", fixture), "utf8"));
  const reference = await verifyQRedSeals(seals, publicKey);
  expect(reference).toMatchObject({ status: "VALID", signature_valid: true });
  const reader = offlineReader();
  try {
    for (const altered of [false, true]) {
      const canvas = page(), context = canvas.getContext("2d");
      if (altered) {
        context.fillStyle = "rgb(254,254,254)";
        context.fillRect(1013, 1415, 1, 1);
      }
      const result = await reader.read(canvas, undefined, options);
      const links = result.codes.filter(item => item.kind === "navigation");
      const comparison = comparePageReading(reference.content, result, canvas, reference.evidence, options);
      const items = createReviewItems(comparison);
      expect(items.some(({ difference }) => difference.expected === "2037" && difference.observed === "2032")).toBe(true);
      // Neither the base page nor the single-pixel QR edit contains VOID.
      expect(result.words.some(word => word.text === "VOID")).toBe(false);
      expect(items.some(item => item.difference.observed === "VOID")).toBe(false);
      const markings = items.filter(item => item.reason === "QRed marking");
      expect(markings).toHaveLength(altered ? 1 : 0);
      if (altered) expect(markings[0].difference.boxes.some(b => b.x0 >= 1010 && b.x1 <= 1082 &&
        b.y0 >= 1380 && b.y1 <= 1452)).toBe(true);
      expect(links).toHaveLength(1);
      if (altered) expect(links[0].confirmedNavigationInk).toBeUndefined();
      else expect(links[0].confirmedNavigationInk).toEqual({ x0: 1010, y0: 1380, x1: 1082, y1: 1452 });
    }
  } finally { reader.dispose(); }
}, 60000);

// Finder measurements only suggest geometry. Every original channel must
// match, even when the RGB values are identical at a translucent pixel.
it("rejects a change in alpha alone", () => {
  const canvas = page(), context = canvas.getContext("2d");
  context.putImageData(new ImageData(new Uint8ClampedArray([255, 255, 255, 254]), 1, 1), 1025, 1394);
  expect([...context.getImageData(1025, 1394, 1, 1).data]).toEqual([255, 255, 255, 254]);
  expect(confirmNavigationInk(canvas, [code], options)[0].confirmedNavigationInk).toBeUndefined();
});

// Permit a one-row finder error in either direction. Never expand the
// search beyond three positions or enlarge the proved OCR exclusion box.
// Rasterization or rotation can prevent proof. Never approximate a match.
it("bounds vertical correction to one pixel on a freshly rendered tile", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([140, 140]);
  await stampWatermarks(pdf, [{ boxes: [], entry: { x: 30, y: 30, width: 70, height: 52 } }], [{ seals: [] }]);
  const image = await withPdfDocument(new Blob([await pdf.save()], { type: "application/pdf" }),
    document => renderPdfPage(document, 1, 4));
  const symbol = scanQrImage(image.data, image.width, image.height, { tryRescaling: false, tryWatermark: false, maxAttempts: 1 });
  expect(symbol).toMatchObject({ data: "HTTPS://QRED.ORG", version: 1 });
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  // Start from the known printed module edge, so the decoder's own
  // subpixel error does not bias the controlled displacements.
  const correction = 248 + 4 * 144 / 29 - symbol.location.topLeftCorner.y;
  for (const dy of [0, -1, 1, -2, 2]) {
    const shifted = structuredClone(symbol);
    for (const key of ["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"])
      shifted.location[key].y += correction + dy;
    const [result] = confirmNavigationInk(canvas, [{ kind: "navigation", symbol: shifted }], options);
    expect(result.confirmedNavigationInk, "offset " + dy).toEqual(Math.abs(dy) <= 1
      ? { x0: 188, y0: 248, x1: 332, y1: 392 } : undefined);
  }
});

// Release the native template even if cancellation arrives after pixel
// acquisition, before the first comparison can accept an exact match.
it.each(["match", "mismatch", "cancel"])("releases the temporary template on %s", outcome => {
  const canvas = page(), controller = new AbortController(), template = createCanvas(1, 1);
  if (outcome === "mismatch") canvas.getContext("2d").fillRect(1013, 1415, 1, 1);
  const allocate = vi.fn(() => {
    if (outcome === "cancel") controller.abort(new Error("Cancelled after allocation"));
    return template;
  });
  vi.stubGlobal("document", { createElement: allocate });
  const check = () => confirmNavigationInk(canvas, [code], { ...options, signal: controller.signal });
  if (outcome === "cancel") expect(check).toThrow("Cancelled after allocation");
  else expect(Boolean(check()[0].confirmedNavigationInk)).toBe(outcome === "match");
  expect(allocate).toHaveBeenCalledExactlyOnceWith("canvas");
  expect([template.width, template.height]).toEqual([0, 0]);
});

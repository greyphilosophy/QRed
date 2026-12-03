import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import QRCode from "qrcode";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEntryQrSymbol, ENTRY_URL } from "../pdf/navigationQr.js";
import { locateNavigationCaption, navigationCaptionRetryScale } from "./photoNavigationCaption.js";
import { preparePhotoReadingPixels } from "./photoReadingPixels.js";
import { isPrintedCaption } from "./photoReading.js";

const word = (text, x0, x1, y0 = 244) => ({ text, confidence: 95, bbox: { x0, x1, y0, y1: y0 + 20 } });
const words = () => [word("Verity", 196, 257), word("at", 265, 281, 246), word("qred.org", 288, 378, 248)];
const digest = canvas => createHash("sha256").update(canvas.getContext("2d")
  .getImageData(0, 0, canvas.width, canvas.height).data).digest("hex");

function photograph(symbol = createEntryQrSymbol()) {
  const canvas = createCanvas(600, 600), context = canvas.getContext("2d");
  context.fillStyle = "#c8c8c8"; context.fillRect(0, 0, 600, 600);
  if (symbol) {
    context.fillStyle = "#393939";
    for (let row = 0; row < symbol.modules.size; row++) for (let col = 0; col < symbol.modules.size; col++)
      if (symbol.modules.get(row, col)) context.fillRect(245 + col * 4, 140 + row * 4, 4, 4);
  }
  return canvas;
}

function preparation() {
  const copies = [], observed = [];
  const prepareImage = vi.fn(async (canvas, options) => {
    // Exercise real independent QR decoding. Caption words and canonical
    // symbol contents are never inputs to the production scanner.
    expect(Object.keys(options)).toEqual(["signal"]);
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const result = preparePhotoReadingPixels(pixels);
    observed.push(result.codes);
    // Native Node canvas resets a zero size to a default dimension. A plain
    // disposable transport surface observes browser-style teardown here.
    const copy = { width: pixels.width, height: pixels.height }; copies.push(copy);
    return { canvas: copy, codes: result.codes };
  });
  return { prepareImage, copies, observed };
}

beforeEach(() => vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) }));
afterEach(() => vi.unstubAllGlobals());

it("preserves the independently decoded symbol and translates every crop location to the original page", async () => {
  const canvas = photograph(), before = digest(canvas), adapter = preparation();
  const found = await locateNavigationCaption(canvas, words(), [], {
    pageNumber: 1, signal: new AbortController().signal, prepareImage: adapter.prepareImage,
  });
  expect(adapter.prepareImage).toHaveBeenCalledOnce();
  expect(found?.code.symbol).toMatchObject({ data: ENTRY_URL, version: 1 });
  expect(found.line.indices).toEqual([0, 1, 2]);
  const expected = { topLeftCorner: [245, 140], topRightCorner: [329, 140],
    bottomLeftCorner: [245, 224], bottomRightCorner: [329, 224] };
  for (const [key, [x, y]] of Object.entries(expected)) {
    expect(found.code.symbol.location[key].x).toBeCloseTo(x, 4);
    expect(found.code.symbol.location[key].y).toBeCloseTo(y, 4);
  }
  const original = adapter.observed[0][0].symbol;
  expect(found.code.symbol).not.toBe(original);
  expect(found.code.symbol.location).not.toBe(original.location);
  for (const [key, point] of Object.entries(original.location)) {
    expect(found.code.symbol.location[key].x - point.x).toBe(150);
    expect(found.code.symbol.location[key].y - point.y).toBe(62);
  }
  expect(adapter.copies.every(copy => copy.width === 0 && copy.height === 0)).toBe(true);
  expect(digest(canvas)).toBe(before);
});

it.each(["absent", "different URL"])("does not manufacture a navigation symbol when the neighboring QR is %s", async kind => {
  const canvas = photograph(kind === "absent" ? null : QRCode.create("EXAMPLE.ORG"));
  const adapter = preparation();
  await expect(locateNavigationCaption(canvas, words(), [], {
    pageNumber: 1, signal: new AbortController().signal, prepareImage: adapter.prepareImage,
  })).resolves.toBeNull();
  expect(adapter.observed.flat().some(code => code.kind === "navigation")).toBe(false);
});

it.each([NaN, Infinity, -1, 700])("rejects invalid caption bounds before attempting a crop (%s)", x0 => {
  const canvas = photograph(), items = words(), adapter = preparation();
  items[0].bbox.x0 = x0;
  return expect(locateNavigationCaption(canvas, items, [], {
    pageNumber: 1, signal: new AbortController().signal, prepareImage: adapter.prepareImage,
  })).resolves.toBeNull().then(() => expect(adapter.prepareImage).not.toHaveBeenCalled());
});

const locatedCode = () => ({ kind: "navigation", x0: 245, y0: 140, x1: 329, y1: 224,
  symbol: { data: ENTRY_URL, version: 1 } });
const weakLeadingGlyph = () => words().map((word, i) => ({ ...word,
  text: i === 0 ? "Verify" : i === 2 ? "gqred.org" : word.text,
  confidence: i === 2 ? 44 : 96 }));

it("routes a weak extra leading glyph only beside an already decoded navigation link without accepting its spelling", async () => {
  const canvas = photograph(), items = weakLeadingGlyph(), original = structuredClone(items), prepareImage = vi.fn();
  const result = await locateNavigationCaption(canvas, items, [locatedCode()], {
    pageNumber: 1, prepareImage, signal: new AbortController().signal,
  });
  expect(result.line).toMatchObject({ indices: [0, 1, 2], retainUrlBounds: true });
  expect(prepareImage).not.toHaveBeenCalled();
  expect(items).toEqual(original);
  expect(isPrintedCaption(items)).toBe(false);
  expect(navigationCaptionRetryScale(items, locatedCode(), { width: 198, height: 40 })).toBe(0);
});

it.each([-1, NaN, Infinity, 85, 99])("does not route an extra leading glyph with invalid or confident URL evidence (%s)", confidence => {
  const items = weakLeadingGlyph(); items[2].confidence = confidence;
  const prepareImage = vi.fn();
  return expect(locateNavigationCaption(photograph(), items, [locatedCode()], {
    pageNumber: 1, prepareImage, signal: new AbortController().signal,
  })).resolves.toBeNull().then(() => expect(prepareImage).not.toHaveBeenCalled());
});

it("retains unknown, duplicated, displaced and independently changed caption candidates", async () => {
  const cases = [
    { name: "missing optical link", codes: [] },
    { name: "duplicate optical links", codes: [locatedCode(), locatedCode()] },
    { name: "missing optical metadata", codes: [{ ...locatedCode(), symbol: undefined }] },
    { name: "different optical URL", codes: [{ ...locatedCode(), symbol: { data: "EXAMPLE.ORG", version: 1 } }] },
    { name: "different symbol version", codes: [{ ...locatedCode(), symbol: { data: ENTRY_URL, version: 2 } }] },
    { name: "other page", pageNumber: 2 },
    { name: "weak first word", edit: items => { items[0].confidence = 84; } },
    { name: "weak second word", edit: items => { items[1].confidence = 84; } },
    { name: "other URL", edit: items => { items[2].text = "other.org"; } },
    { name: "separate prefix", edit: items => { items.splice(2, 0, word("g", 284, 287, 248)); } },
    { name: "duplicate captions", edit: items => { items.push(...structuredClone(items)); } },
    { name: "moved caption", edit: items => { items.forEach(w => { w.bbox.y0 += 200; w.bbox.y1 += 200; }); } },
  ];
  for (const test of cases) {
    const items = weakLeadingGlyph(), prepareImage = vi.fn(); test.edit?.(items);
    expect(await locateNavigationCaption(photograph(), items, test.codes ?? [locatedCode()], {
      pageNumber: test.pageNumber ?? 1, prepareImage, signal: new AbortController().signal,
    }), test.name).toBeNull();
    expect(prepareImage, test.name).not.toHaveBeenCalled();
  }
});

it("permits one bounded larger scale for a weak URL beside an independently decoded navigation symbol", () => {
  const caption = [{ text: "Verify", confidence: 96 }, { text: "at", confidence: 92 }, { text: "gred.org", confidence: 64 }];
  const code = { kind: "navigation", symbol: { data: ENTRY_URL, version: 1 } };
  const before = structuredClone(caption);
  expect(navigationCaptionRetryScale(caption, code, { width: 138, height: 31 })).toBe(3);
  expect(caption).toEqual(before);
  expect(navigationCaptionRetryScale(caption, { ...code, symbol: undefined }, { width: 138, height: 31 })).toBe(0);
  expect(navigationCaptionRetryScale(caption, { ...code, symbol: { data: "EXAMPLE.ORG", version: 1 } },
    { width: 138, height: 31 })).toBe(0);
  expect(navigationCaptionRetryScale(caption, code, { width: 400, height: 100 })).toBe(0);
  expect(navigationCaptionRetryScale(caption, code, { width: Infinity, height: 31 })).toBe(0);
});

it.each([
  { name: "a confidently changed URL", caption: [
    { text: "Verify", confidence: 96 }, { text: "at", confidence: 92 }, { text: "gred.org", confidence: 95 }] },
  { name: "an unrelated URL", caption: [
    { text: "Verify", confidence: 96 }, { text: "at", confidence: 92 }, { text: "other.org", confidence: 64 }] },
  { name: "a weak preceding word", caption: [
    { text: "Verify", confidence: 40 }, { text: "at", confidence: 92 }, { text: "qred.org", confidence: 64 }] },
])("does not spend a navigation retry on $name", ({ caption }) => {
  expect(navigationCaptionRetryScale(caption, { kind: "navigation", symbol: { data: ENTRY_URL, version: 1 } },
    { width: 138, height: 31 })).toBe(0);
});

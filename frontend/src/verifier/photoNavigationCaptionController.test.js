import { createCanvas } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import { createPhotoOcrReader } from "./photoOcr.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";

afterEach(() => vi.unstubAllGlobals());
const token = (text, x0, x1, y0, confidence = 96) => ({ text, confidence, bbox: { x0, x1, y0, y1: y0 + 20 } });
const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });

async function readCaption({ editOriginal, editIndependent, editRetry, extraBefore = [], extraAfter = [] } = {}) {
  const canvas = createCanvas(600, 600), context = canvas.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, 600, 600);
  const original = [token("Verify", 196, 257, 244), token("at", 265, 281, 246), token("gqred.org", 288, 378, 248, 44)];
  editOriginal?.(original);
  const words = [token("Friday", 20, 80, 20), ...extraBefore, ...original, ...extraAfter];
  // Recognition and the already completed optical scan are controlled here.
  // Real decoding, actual printed URL edits and captured-browser PNGs are
  // covered separately; no expected text is passed to this reader's engine.
  const independent = original.map((word, i) => ({ text: i === 2 ? "qred.org" : word.text, confidence: i === 2 ? 85 : 96,
    bbox: { x0: (word.bbox.x0 - 188) * 2, x1: (word.bbox.x1 - 188) * 2,
      y0: (word.bbox.y0 - 236) * 2, y1: (word.bbox.y1 - 236) * 2 + (i === 2 ? 1 : 0) } }));
  const recognize = vi.fn().mockResolvedValueOnce(pack(words));
  if (editRetry) {
    const retry = independent.map(word => ({ ...word, bbox: Object.fromEntries(
      Object.entries(word.bbox).map(([key, value]) => [key, Math.round(value * 1.5)])) }));
    independent[2].confidence = 82;
    editRetry(retry);
    recognize.mockResolvedValueOnce(pack(independent)).mockResolvedValue(pack(retry));
  } else recognize.mockResolvedValue(pack(independent));
  editIndependent?.(independent);
  const engine = { setParameters: vi.fn().mockResolvedValue(), terminate: vi.fn(), recognize };
  const navigation = { kind: "navigation", x0: 245, y0: 140, x1: 329, y1: 224,
    symbol: { data: "HTTPS://QRED.ORG", version: 1, location: {
      topLeftCorner: { x: 245, y: 140 }, topRightCorner: { x: 329, y: 140 },
      bottomRightCorner: { x: 329, y: 224 }, bottomLeftCorner: { x: 245, y: 224 },
    } } };
  const prepareImage = vi.fn(async () => ({ canvas: createCanvas(1, 1), codes: [navigation] }));
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const reader = createPhotoOcrReader(async () => engine, prepareImage);
  try {
    const reading = await reader.read(canvas, () => {}, { pageNumber: 1 });
    const reviews = createReviewItems(comparePageReading("Friday", reading, canvas, undefined, { pageNumber: 1 }));
    expect(prepareImage).toHaveBeenCalledOnce();
    expect(engine.recognize).toHaveBeenCalledTimes(editRetry ? 3 : 2);
    for (const call of engine.recognize.mock.calls) expect(call.slice(1)).toEqual([{}, { text: true, blocks: true }]);
    expect(engine.setParameters.mock.calls.some(([parameters]) =>
      Object.keys(parameters).some(key => /whitelist|blacklist|user_words|user_patterns/.test(key)))).toBe(false);
    return { reading, reviews, original };
  } finally { reader.dispose(); }
}

// All three printed words must occupy their original places on an
// independent reading. Other lettering inside or beside this crop
// never belongs to the confirmed caption.
it("confirms the existing exact 2x reread at confidence 85 while retaining the original URL footprint", async () => {
  const { reading, reviews, original } = await readCaption();
  expect(reviews).toEqual([]);
  const confirmed = reading.words.filter(word => word.confirmedNavigationCaption);
  expect(confirmed.map(word => word.text)).toEqual(["Verify", "at", "qred.org"]);
  expect(confirmed[2].confidence).toBe(85);
  // Keep the tighter glyph bounds from the original photograph.
  expect(confirmed.map(word => word.bbox)).toEqual(original.map(word => word.bbox));
});

// The weak doubled-glyph route cannot drop a real prefix, suffix or outside
// stroke merely because a tighter word box reads as the expected URL.
// Retain every original edge.
it.each([
  { name: "a dropped leading prefix", edge: "x0", delta: 16 },
  { name: "a dropped suffix", edge: "x1", delta: -4 },
  { name: "lost ink above the URL", edge: "y0", delta: 4 },
  { name: "lost ink below the URL", edge: "y1", delta: -4 },
])("preserves the original weak reading when a confident closer reading has $name", async ({ edge, delta }) => {
  const { reading, reviews } = await readCaption({ editIndependent: words => { words[2].bbox[edge] += delta; } });
  expect(reading.words.some(word => word.confirmedNavigationCaption)).toBe(false);
  expect(reading.words.some(word => word.text === "gqred.org")).toBe(true);
  expect(reviews.some(item => item.difference.observed?.includes("gqred.org"))).toBe(true);
});

it.each(["gqred.org", "other.org"])("retains an independently read changed URL %s", async text => {
  const { reading, reviews } = await readCaption({ editIndependent: words => { words[2].text = text; words[2].confidence = 96; } });
  expect(reading.words.some(word => word.confirmedNavigationCaption)).toBe(false);
  expect(reviews.length).toBeGreaterThan(0);
});

it("does not auto-confirm a confident initial extra-prefix reading even if the generic reread becomes exact", async () => {
  const { reading, reviews } = await readCaption({ editOriginal: words => { words[2].confidence = 95; } });
  expect(reading.words.some(word => word.confirmedNavigationCaption)).toBe(false);
  expect(reviews.length).toBeGreaterThan(0);
});

it.each(["g", "not", "2"])("retains a separate neighboring %s when the caption confirms", async text => {
  const { reading, reviews } = await readCaption({ extraBefore: [token(text, 176, 190, 244)] });
  expect(reading.words.filter(word => word.confirmedNavigationCaption)).toHaveLength(3);
  expect(reviews.some(item => item.difference.observed === text)).toBe(true);
});

it("retains an additional original word that the crop did not read", async () => {
  const { reading, reviews } = await readCaption({ extraAfter: [token("not", 382, 420, 244)] });
  expect(reading.words.filter(word => word.confirmedNavigationCaption)).toHaveLength(3);
  expect(reviews.some(item => item.difference.observed === "not")).toBe(true);
});

it("does not confirm a four-word independent caption reading", async () => {
  const { reading, reviews } = await readCaption({ editIndependent: words => words.push(token("not", 382, 394, 20)) });
  expect(reading.words.some(word => word.confirmedNavigationCaption)).toBe(false);
  expect(reading.words.some(word => word.text === "gqred.org")).toBe(true);
  expect(reviews.length).toBeGreaterThan(0);
});

// In CI #1451 both camera routes read the whole caption correctly at 2×.
// The confident 3× URL box started one enlarged pixel lower and ended one
// enlarged pixel earlier. Both boxes included all original pixel centers.
function quantizedRetry(words) {
  words[2].bbox.y0++;
  words[2].bbox.x1--;
}

it("retains the entire source footprint when two exact reads differ by a third of a pixel", async () => {
  const { reading, reviews, original } = await readCaption({ editRetry: quantizedRetry });
  const caption = reading.words.filter(word => word.confirmedNavigationCaption);
  expect(caption.map(word => word.text)).toEqual(["Verify", "at", "qred.org"]);
  expect(caption.map(word => word.bbox)).toEqual(original.map(word => word.bbox));
  expect(reviews).toEqual([]);
});

it.each([
  ["a changed 2× URL", words => { words[2].text = "gred.org"; }],
  ["missing 2× coordinates", words => { delete words[2].bbox; }],
  ["a shortened 2× box", words => { words[2].bbox.x1--; }],
  ["a missing source column", undefined, words => { words[2].bbox.x1--; }],
  ["a missing source row", undefined, words => { words[2].bbox.y0++; }],
  ["a changed 3× URL", undefined, words => { words[2].text = "gred.org"; }],
  ["a weak 3× URL", undefined, words => { words[2].confidence = 84; }],
])("preserves the original finding with %s", async (_label, editIndependent, editLast) => {
  const { reading, reviews } = await readCaption({
    editIndependent, editRetry(words) { quantizedRetry(words); editLast?.(words); },
  });
  expect(reading.words.some(word => word.confirmedNavigationCaption)).toBe(false);
  expect(reviews.some(item => item.difference.observed?.includes("gqred.org"))).toBe(true);
});

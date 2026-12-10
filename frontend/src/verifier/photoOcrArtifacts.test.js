import { createCanvas } from "@napi-rs/canvas";
import { expect, it } from "vitest";
import { invertSolidFill, mergeArtifactRetries, solidFillRetries, uniformPunctuationArtifacts } from "./photoOcrArtifacts.js";
import { applyTextRetries } from "./photoOcrRetry.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";

function fixture(fill = "black") {
  const canvas = createCanvas(600, 500), context = canvas.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, 600, 500);
  context.fillStyle = fill; context.fillRect(30, 200, 540, 40);
  context.fillStyle = "white";
  // Actual foreground ink lies in the independent second reading's boxes.
  // The original punctuation box overshoots into the first real word.
  context.fillRect(250, 210, 15, 20); context.fillRect(275, 210, 15, 20);
  context.fillRect(310, 210, 20, 20); context.fillRect(340, 210, 20, 20);
  const word = (text, confidence, x0, x1) => ({ text, confidence, lineId: "banner",
    bbox: { x0, y0: 210, x1, y1: 230 } });
  const before = [word("~~", 12, 40, 265), word("Status", 72, 270, 290), word("Complete", 69, 310, 360)];
  const after = [word("Status", 97, 250, 290), word("Complete", 97, 310, 360)];
  return { canvas, context, before, after };
}

// The page reader can call a wide banner "~~" and clip its white lettering.
// Recover the entire connected fill from the observed pixels alone, with
// room around the lettering. Signed wording must never determine this crop.
function bannerSample({ x = 20, y = 30, width = 120, height = 20, fill = "black" } = {}) {
  const canvas = createCanvas(160, 80), context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = fill;
  context.fillRect(x, y, width, height);
  const word = { text: "~~", confidence: 12, bbox: { x0: 50, x1: 100, y0: 35, y1: 45 } };
  return { canvas, context, word, plan: budget => solidFillRetries(canvas, [word], budget) };
}

it("starts on the measured fill and excludes diagonal contact from the inversion bounds", () => {
  const { context, plan } = bannerSample();
  context.fillRect(19, 29, 1, 1);
  // The OCR box begins inside a white hole, with no black neighbor.
  context.fillStyle = "white";
  context.fillRect(49, 34, 3, 3);
  expect(plan()).toMatchObject([{
    bbox: { x0: 16, x1: 144, y0: 26, y1: 54 },
    solidFill: { x0: 20, x1: 140, y0: 30, y1: 50 },
  }]);
  // A solid sample alone cannot justify inverting a sparse surrounding area.
  context.fillRect(105, 31, 34, 18);
  expect(plan()).toEqual([]);
});

it("rejects fills clipped by the page or either edge of the vertical search window", () => {
  for (const bounds of [{ x: 0, width: 140 }, { width: 140 }, { y: 25, height: 25 }, { height: 25 }])
    expect(bannerSample(bounds).plan(), JSON.stringify(bounds)).toEqual([]);
});

it("requires both the observed box and the connected fill to be four times as wide as tall", () => {
  const { word, plan } = bannerSample({ x: 24, width: 80 });
  word.bbox.x1 = 90;
  expect(plan()).toHaveLength(1);
  word.bbox.x1--;
  expect(plan()).toEqual([]);
  expect(bannerSample({ x: 25, width: 79 }).plan()).toEqual([]);
});

// A dark texture can contain real faint strokes. Count only identical opaque
// colors so that thresholding cannot turn them into a uniform digital fill.
it.each(["white", "rgb(0,1,0)", "transparent"])("checks the exact 80% fill boundary with %s pixels", fill => {
  const { context, plan } = bannerSample();
  const mark = (x, width, height) => {
    if (fill === "transparent") context.clearRect(x, 35, width, height);
    else { context.fillStyle = fill; context.fillRect(x, 35, width, height); }
  };
  mark(65, 10, 10);
  expect(plan()).toHaveLength(1);
  mark(75, 1, 1);
  expect(plan()).toEqual([]);
});

it("limits even a uniform fill by its brightest channel", () => {
  expect(bannerSample({ fill: "rgb(0,0,32)" }).plan()).toHaveLength(1);
  expect(bannerSample({ fill: "rgb(0,0,33)" }).plan()).toEqual([]);
});

it("charges the sample and search region before reading and stops after two misses", () => {
  const { canvas, context, word, plan } = bannerSample();
  const read = context.getImageData.bind(context), sizes = [];
  context.getImageData = (x, y, w, h) => { sizes.push(w * h); return read(x, y, w, h); };
  expect(plan(499)).toEqual([]);
  expect(sizes).toEqual([]);
  expect(plan(5299)).toEqual([]);
  expect(sizes).toEqual([500]);
  sizes.length = 0;
  expect(plan(5300)).toHaveLength(1);
  expect(sizes).toEqual([500, 4800]);
  sizes.length = 0;
  context.clearRect(0, 0, canvas.width, canvas.height);
  expect(solidFillRetries(canvas, [word, word, word])).toEqual([]);
  expect(sizes).toEqual([500, 500]);
});

it("retries the whole connected inverse banner without clipping any original reading", () => {
  const f = fixture(), pixels = f.canvas.toBuffer("image/png");
  const plans = solidFillRetries(f.canvas, f.before);
  expect(plans).toHaveLength(1);
  expect(plans[0].indices).toEqual([0, 1, 2]);
  expect(plans[0].bbox.x0).toBeLessThanOrEqual(30);
  expect(plans[0].bbox.x1).toBeGreaterThanOrEqual(570);
  expect(plans[0].bbox.y0).toBeLessThanOrEqual(200);
  expect(plans[0].bbox.y1).toBeGreaterThanOrEqual(240);
  expect(f.canvas.toBuffer("image/png")).toEqual(pixels);
});

// Inversion preserves every color difference, including faint foreground.
// Apply it only to the measured solid rectangle, leaving surrounding paper
// and any extra lettering in the crop untouched. The retained page is never
// edited; this is an independent OCR input with a reversible pixel mapping.
it("inverts every original color without erasing faint ink or touching pixels outside the banner", () => {
  const f = fixture();
  f.context.fillStyle = "rgb(1,2,3)"; f.context.fillRect(100, 220, 5, 1);
  const image = f.context.getImageData(0, 0, 600, 500), original = image.data.slice();
  const region = { x0: 30, x1: 570, y0: 200, y1: 240 }, crop = { x0: 0, x1: 600, y0: 0, y1: 500 };
  invertSolidFill(image, crop, region);
  expect([...image.data.slice((220 * 600 + 100) * 4, (220 * 600 + 100) * 4 + 4)]).toEqual([254, 253, 252, 255]);
  expect([...image.data.slice(0, 4)]).toEqual([...original.slice(0, 4)]);
  invertSolidFill(image, crop, region);
  expect(image.data.every((value, index) => value === original[index])).toBe(true);
  expect(f.context.getImageData(0, 0, 600, 500).data.every((value, index) => value === original[index])).toBe(true);
});

it("bounds inspection work when repeated punctuation candidates have no enclosing fill", () => {
  const canvas = createCanvas(600, 500), context = canvas.getContext("2d");
  context.fillStyle = "black"; context.fillRect(0, 0, 600, 500);
  const words = Array.from({ length: 100 }, (_, index) => ({ text: "~~", confidence: 12,
    bbox: { x0: 20, x1: 500, y0: 10 + index * 3, y1: 30 + index * 3 } }));
  const actual = context.getImageData.bind(context);
  let pixels = 0, calls = 0;
  context.getImageData = (x, y, width, height) => { pixels += width * height; calls++; return actual(x, y, width, height); };
  expect(solidFillRetries(canvas, words, 50000)).toEqual([]);
  expect(pixels).toBeLessThanOrEqual(50000);
  expect(calls).toBeLessThanOrEqual(4);
});

// An absent OCR fragment is resolved only if the independent closer reading
// accounts for EVERY nonuniform pixel. A real minus, punctuation stroke or
// faint addition anywhere outside those actual word boxes prevents removal.
// Confidence alone, an empty reread, or agreement with the seal cannot do so.
it("settles spurious punctuation only after a confident reread covers every actual foreground pixel", () => {
  const f = fixture(), candidate = solidFillRetries(f.canvas, f.before)[0];
  const nonText = uniformPunctuationArtifacts(f.canvas, f.before, f.after);
  expect(nonText).toEqual([f.before[0]]);
  const compare = words => comparePageReading("Status Complete", { words }, f.canvas);
  const result = applyTextRetries(f.before, [{ candidate, words: f.after, nonText }], compare);
  expect(result.retryReviews).toEqual([]);
  expect(createReviewItems(comparePageReading("Status Complete", result, f.canvas))).toEqual([]);
  const noProof = applyTextRetries(f.before, [{ candidate, words: f.after }], compare);
  expect(noProof.retryReviews).toHaveLength(1);
});

// Replacements are applied to the same original word array. A broader crop
// and a narrower fill crop must never both remove the same source indices:
// otherwise their insertions could overwrite one another and lose extra ink.
it("retains an added word outside a fill when a broader retry overlaps the same source words", () => {
  const before = ["Status", "Complete", "VOID"].map((text, index) => ({ text, confidence: index === 2 ? 97 : 70,
    bbox: { x0: 100 + index * 100, x1: 180 + index * 100, y0: 100, y1: 120 } }));
  const row = { indices: [0, 1, 2], bbox: { x0: 90, x1: 390, y0: 90, y1: 130 },
    signedLine: true, signedText: "Status Complete", priority: 0 };
  const fill = { indices: [0, 1], bbox: { x0: 90, x1: 290, y0: 90, y1: 130 }, signedLine: false, priority: 2 };
  const selected = mergeArtifactRetries([row], [fill], 12);
  const reread = candidate => candidate.indices.map(index => ({ ...before[index], confidence: 99 }));
  const compare = words => comparePageReading("Status Complete", { words }, { width: 600, height: 500 });
  const result = applyTextRetries(before, selected.map(candidate => ({ candidate, words: reread(candidate) })), compare);
  expect(result.words.map(word => word.text)).toEqual(["Status", "Complete", "VOID"]);
  expect(createReviewItems(compare(result.words)).some(item => item.difference.observed === "VOID")).toBe(true);
  expect(new Set(selected.flatMap(candidate => candidate.indices)).size).toBe(selected.flatMap(candidate => candidate.indices).length);
});

it.each(["minus", "punctuation", "faint mark", "colored mark"])("retains a real %s omitted from the reread", kind => {
  const f = fixture();
  f.context.fillStyle = kind === "faint mark" ? "rgb(1,1,1)" : kind === "colored mark" ? "rgb(0,0,1)" : "white";
  f.context.fillRect(100, 219, kind === "punctuation" ? 2 : 15, kind === "punctuation" ? 2 : 1);
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after)).toEqual([]);
});

it("retains a faint continuing stroke even when its end touches a bright recognized glyph", () => {
  const f = fixture();
  f.context.fillStyle = "rgb(1,1,1)"; f.context.fillRect(247, 219, 3, 1);
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after)).toEqual([]);
});

// OCR boxes can round inward through antialiasing. Only a single layer of
// dim gray pixels touching a bright glyph inside a confident reading can be
// attributed to it. Expanding the entire box could hide an added stroke.
const gray = value => [value, value, value, 255];
function putPixel(context, x, y, rgba) {
  const pixel = context.createImageData(1, 1);
  pixel.data.set(rgba);
  context.putImageData(pixel, x, y);
  expect([...context.getImageData(x, y, 1, 1).data]).toEqual(rgba);
}

it.each([
  ["left", -1, 0], ["right", 1, 0], ["above", 0, -1], ["below", 0, 1],
])("accepts a one-pixel fringe %s of a bright glyph at the confidence threshold", (_, dx, dy) => {
  const f = fixture();
  f.context.fillStyle = "black";
  f.context.fillRect(40, 210, 225, 20);
  const glyph = { ...f.after[0], confidence: 85, bbox: { x0: 200, x1: 201, y0: 219, y1: 220 } };
  putPixel(f.context, 200, 219, gray(254));
  putPixel(f.context, 200 + dx, 219 + dy, gray(127));
  expect(uniformPunctuationArtifacts(f.canvas, f.before, [glyph])).toEqual([f.before[0]]);
  expect(uniformPunctuationArtifacts(f.canvas, f.before, [{ ...glyph, confidence: 84 }])).toEqual([]);
});

it.each([
  { name: "exact brightness and ratio thresholds", accepted: true },
  { name: "diagonal contact only", y: 218 },
  { name: "one blank pixel between strokes", x: 248 },
  { name: "a dim neighbor", edge: gray(63), glyph: gray(127) },
  { name: "a neighbor below twice the edge intensity", edge: gray(100), glyph: gray(199) },
  { name: "a green difference in the edge", edge: [64, 63, 64, 255] },
  { name: "a blue difference in the edge", edge: [64, 64, 65, 255] },
  { name: "a translucent edge", edge: [64, 64, 64, 254] },
  { name: "a green difference in the glyph", glyph: [128, 127, 128, 255] },
  { name: "a blue difference in the glyph", glyph: [128, 128, 129, 255] },
  { name: "a translucent glyph", glyph: [255, 255, 255, 254] },
  { name: "a nonblack fill", fill: "#000010" },
])("checks the original banner pixels through review with $name", ({
  x = 249, y = 219, edge = gray(64), glyph = gray(128), fill = "black", accepted = false,
}) => {
  const f = fixture(fill);
  // Replace the first white bar with one measured glyph pixel.
  f.context.fillStyle = fill;
  f.context.fillRect(250, 210, 15, 20);
  putPixel(f.context, x, y, edge);
  putPixel(f.context, 250, 219, glyph);
  const nonText = uniformPunctuationArtifacts(f.canvas, f.before, f.after);
  expect(nonText).toEqual(accepted ? [f.before[0]] : []);
  const [candidate] = solidFillRetries(f.canvas, f.before);
  expect(candidate.indices).toEqual([0, 1, 2]);
  const result = applyTextRetries(f.before, [{ candidate, words: f.after, nonText }],
    words => comparePageReading("Status Complete", { words }, f.canvas));
  const items = createReviewItems(comparePageReading("Status Complete", result, f.canvas));
  expect(items.map(item => item.difference.observed)).toEqual(accepted ? [] : ["~~ Status Complete"]);
  if (!accepted) expect(items[0].difference.boxes).toEqual([candidate.bbox]);
});

// A broad reread could leave too little background to prove the punctuation
// spurious. At least half of the original crop must be independently checked.
it("requires half the punctuation crop outside the reread even on a flat fill", () => {
  const f = fixture();
  f.before[0].bbox.x1 = 264;
  f.after[0].bbox.x0 = 152;
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after)).toEqual([f.before[0]]);
  f.after[0].bbox.x0--;
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after)).toEqual([]);
});

it("does not scan malformed, oversized, or unbounded repeated punctuation boxes", () => {
  const f = fixture(), actual = f.context.getImageData.bind(f.context);
  let pixels = 0;
  f.context.getImageData = (x, y, width, height) => { pixels += width * height; return actual(x, y, width, height); };
  const invalid = [{ ...f.before[0], bbox: { x0: 0, y0: 0, x1: Infinity, y1: 500 } },
    { ...f.before[0], bbox: { x0: 0, y0: 0, x1: 600, y1: 500 } }];
  expect(uniformPunctuationArtifacts(f.canvas, invalid, f.after)).toEqual([]);
  expect(pixels).toBe(0);
  uniformPunctuationArtifacts(f.canvas, Array.from({ length: 100 }, () => f.before[0]), f.after,
    { remainingPixels: 5000, remainingAttempts: 2 });
  expect(pixels).toBeLessThanOrEqual(5000);
});

it("fails closed for incomplete, inverted and out-of-page geometry on either reading", () => {
  const f = fixture();
  for (const bbox of [{}, { x0: 20, y0: 210, y1: 230 }, { x0: 40, x1: 39, y0: 210, y1: 230 },
    { x0: -1, x1: 265, y0: 210, y1: 230 }, { x0: 40, x1: 601, y0: 210, y1: 230 }]) {
    expect(uniformPunctuationArtifacts(f.canvas, [{ ...f.before[0], bbox }], f.after)).toEqual([]);
    expect(uniformPunctuationArtifacts(f.canvas, f.before, [{ ...f.after[0], bbox }, f.after[1]])).toEqual([]);
    expect(solidFillRetries(f.canvas, [{ ...f.before[0], bbox }])).toEqual([]);
  }
});

it("shares the proof budget across independent retry crops", () => {
  const f = fixture(), budget = { remainingPixels: 7000, remainingAttempts: 2 };
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after, budget)).toEqual([f.before[0]]);
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after, budget)).toEqual([]);
  expect(budget.remainingPixels).toBe(2500);
  expect(budget.remainingAttempts).toBe(0);
});

it.each(["not", "2032", "Paid", "VOID"])("never erases an omitted %s based on flat fill or agreement with the seal", text => {
  const f = fixture(), before = [{ ...f.before[0], text }, ...f.before.slice(1)];
  expect(uniformPunctuationArtifacts(f.canvas, before, f.after)).toEqual([]);
});

it("does not treat a low-confidence, empty, clipped or almost completely overlapping reread as proof", () => {
  const f = fixture();
  expect(uniformPunctuationArtifacts(f.canvas, f.before, [])).toEqual([]);
  expect(uniformPunctuationArtifacts(f.canvas, f.before, f.after.map(word => ({ ...word, confidence: 40 })))).toEqual([]);
  const clipped = f.after.map((word, i) => i ? word : { ...word, bbox: { ...word.bbox, x0: 260 } });
  expect(uniformPunctuationArtifacts(f.canvas, f.before, clipped)).toEqual([]);
  const broad = f.after.map((word, i) => i ? word : { ...word, bbox: { ...word.bbox, x0: 40 } });
  expect(uniformPunctuationArtifacts(f.canvas, f.before, broad)).toEqual([]);
});

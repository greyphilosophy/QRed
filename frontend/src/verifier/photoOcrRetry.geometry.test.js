import { expect, it } from "vitest";
import { applyTextRetries, planTextRetries } from "./photoOcrRetry.js";
import { compareLocatedPhotoText } from "./photoTextLayout.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";

const page = { width: 1200, height: 1600 };
const word = (text, box, lineId = "engine-row", confidence = 60) => ({
  text, confidence, lineId,
  bbox: { x0: box[0], y0: box[1], x1: box[2], y1: box[3] },
});
const line = (text, [x0, y0, x1, y1]) => ({ text, bbox: { x0, y0, x1, y1 },
  polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
});
const sameIndices = (candidate, indices) => candidate.indices.length === indices.length
  && indices.every(index => candidate.indices.includes(index));
const encloses = (outer, inner) => outer.x0 <= inner.x0 && outer.y0 <= inner.y0
  && outer.x1 >= inner.x1 && outer.y1 >= inner.y1;
const intersects = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const containsOnlySelectedInk = (candidate, words, indices) => words.every(({ bbox }, index) =>
  indices.includes(index) ? encloses(candidate.bbox, bbox) : !intersects(candidate.bbox, bbox));

function completeCrop(plans, words, indices) {
  return plans.find(candidate => sameIndices(candidate, indices)
    && containsOnlySelectedInk(candidate, words, indices));
}

it.each([
  ["distant columns", [850, 100, 990, 120]],
  ["different baselines", [100, 180, 240, 200]],
])("does not trust a shared engine line ID across %s", (_kind, secondBox) => {
  const words = [word("R1VER", [100, 100, 180, 120]), word("W0RKSHOP", secondBox)];
  const comparison = comparePageReading("RIVER WORKSHOP", { words }, page);
  expect(comparison.words.every(item => item.status !== "matched")).toBe(true);
  const plans = planTextRetries(words, comparison, null, page);

  // Both readings remain retryable, but not as one single-line crop. A broad
  // crop fed to PSM 7 cannot establish either column/row independently.
  // Checking IDs alone would permit two supposedly separate candidates that
  // still pass the same broad image to OCR. Check the actual crop bounds too.
  for (const index of [0, 1]) {
    expect(completeCrop(plans, words, [index]),
      `Word ${index} needs a complete crop that excludes the other word's ink`).toBeDefined();
  }
  expect(plans.some(candidate => sameIndices(candidate, [0, 1]) && !candidate.prose)).toBe(false);
});

it("retains a useful signed-line retry when a broad residual group crosses its empty padding", () => {
  // Entirely fictional geometry: an oversized pictogram and distant QR-like
  // mark share an engine row, while ordinary words have signed locations.
  const lines = [line("7 Workshop", [150, 150, 300, 180]),
    line("Learning today", [125, 195, 310, 220])];
  const words = [
    word("|", [100, 70, 170, 170], "mixed-row"),
    word("Dept", [170, 149, 190, 161], "mixed-row", 96),
    word("Workshop", [200, 155, 280, 175], "mixed-row", 97),
    word("QR", [900, 135, 940, 180], "mixed-row"),
    word("Learning", [130, 202, 220, 216], "slogan", 97),
    word("t0day", [230, 202, 280, 216], "slogan"),
  ];
  const comparison = compareLocatedPhotoText(lines.map(item => item.text).join("\n"), words, page, lines);
  expect(comparison.differences).toContainEqual(expect.objectContaining({ expected: "7", observed: "Dept" }));
  expect(comparison.differences).toContainEqual(expect.objectContaining({ expected: "today", observed: "t0day" }));
  const plans = planTextRetries(words, comparison, lines, page);

  const slogan = completeCrop(plans, words, [4, 5]);
  expect(slogan, "The readable slogan must not lose its retry to a multi-row residual crop").toBeDefined();
  expect(slogan.signedText).toBe("Learning today");
});

// A tall residual mark must not steal a nearby lettering retry when only
// their empty padding overlaps.
it("separates empty horizontal padding between a nearby tall mark and ordinary lettering", () => {
  const words = [word("|", [100, 50, 110, 170]), word("W0RKSHOP", [120, 100, 240, 120])];
  const comparison = comparePageReading("WORKSHOP", { words }, page);
  const plans = planTextRetries(words, comparison, null, page);
  const mark = completeCrop(plans, words, [0]);
  const lettering = completeCrop(plans, words, [1]);
  expect(mark, "Splitting a tall mark must not discard its observation").toBeDefined();
  expect(lettering, "Empty crop padding must not suppress the lettering retry").toBeDefined();
  expect(intersects(mark.bbox, lettering.bbox)).toBe(false);
});

it("keeps adjacent words from one real line together for a complete retry", () => {
  const words = [word("R1VER", [100, 100, 180, 120]),
    word("WORKSHOP", [190, 100, 330, 120], "engine-row", 97)];
  const plans = planTextRetries(words, comparePageReading("RIVER WORKSHOP", { words }, page), null, page);
  expect(completeCrop(plans, words, [0, 1])).toBeDefined();
});

it("keeps a thin inline sign inside its complete observed-row retry", () => {
  const words = [word("TotaI", [100, 100, 180, 120]),
    word("-", [190, 109, 202, 111], "engine-row", 96),
    word("700", [212, 100, 250, 120], "engine-row", 97)];
  const comparison = comparePageReading("Total - 700", { words }, page);
  const plans = planTextRetries(words, comparison, null, page);
  expect(completeCrop(plans, words, [0, 1, 2])).toBeDefined();
});

it("honors a complete signed field row even when its label and value are far apart", () => {
  const lines = [line("Balance 120.00", [90, 90, 1010, 140])];
  const words = [word("Balance", [100, 100, 220, 120], "field", 97),
    word("12O.OO", [850, 100, 990, 120], "field")];
  const comparison = compareLocatedPhotoText(lines[0].text, words, page, lines);
  const plans = planTextRetries(words, comparison, lines, page);
  const complete = completeCrop(plans, words, [0, 1]);
  expect(complete).toBeDefined();
  expect(complete.signedText).toBe(lines[0].text);
});

it("preserves an added word outside the signed rows when planning their retries", () => {
  const lines = [line("Learning today", [125, 195, 310, 220])];
  const words = [word("Learning", [130, 202, 220, 216], "slogan", 97),
    word("t0day", [230, 202, 280, 216], "slogan"),
    word("VOID", [700, 450, 780, 475], "addition", 96)];
  const before = structuredClone(words);
  const comparison = compareLocatedPhotoText(lines[0].text, words, page, lines);
  const plans = planTextRetries(words, comparison, lines, page);
  expect(plans.some(candidate => candidate.indices.includes(2))).toBe(true);
  expect(createReviewItems(comparison).some(item => item.difference.observed === "VOID")).toBe(true);
  expect(words).toEqual(before);
});

it("does not use a nearby source misreading to excuse a different low-confidence digit", () => {
  const reference = { ...line("Inspection year 2037", [100, 400, 500, 440]),
    sourceReading: "Inspection year 2032" };
  const words = [word("Inspection", [110, 410, 250, 430], "year", 97),
    word("year", [260, 410, 320, 430], "year", 96),
    word("2038", [330, 410, 390, 430], "year", 62)];
  const comparison = compareLocatedPhotoText(reference.text, words, page, [reference]);
  const finding = comparison.differences.find(difference => difference.expected === "2037");
  expect(finding).toMatchObject({ observed: "2038" });
  expect(finding.sourceReading).toBeUndefined();
  expect(comparison.status).not.toBe("matches");
  expect(createReviewItems(comparison).some(item => item.difference.expected === "2037")).toBe(true);
});

// A clipped glyph may belong to a neighboring row or column. A retry can
// replace only complete words, including additions from another engine row.
it.each([
  ["x0", [96, 105, 102, 115], -1],
  ["x1", [198, 105, 204, 115], 1],
  ["y0", [140, 96, 155, 102], -1],
  ["y1", [140, 118, 155, 124], 1],
])("includes an addition exactly at %s but rejects a one-pixel cut", (edge, box, step) => {
  const words = [word("TotaI", [100, 100, 200, 120]), word("+", box, "addition", 97)];
  const plan = () => planTextRetries(words, comparePageReading("Total", { words }, page), null, page);
  const complete = completeCrop(plan(), words, [0, 1]);
  expect(complete).toBeDefined();
  expect(complete.bbox[edge]).toBe(words[1].bbox[edge]);
  words[1].bbox[edge] += step;
  expect(plan().some(candidate => candidate.indices.includes(0))).toBe(false);
});

// Separate only empty padding. The plus extends beyond the signed box
// away from the second field, so trimming to the two signed boxes alone
// would cut through it. Neither retry may lose ink to the other.
it.each([
  ["rows", [100, 100, 240, 120], [105, 118, 112, 124], [190, 125, 300, 145]],
  ["columns", [100, 100, 180, 125], [178, 101, 184, 108], [185, 115, 270, 135]],
])("protects the entire signed area and added ink between adjacent %s", (_kind, first, mark, second) => {
  // A disputed number gets priority. Exercise both orders of insertion.
  for (const firstIsNumber of [false, true]) {
    const lines = [line(firstIsNumber ? "2037" : "Total", first), line(firstIsNumber ? "Total" : "2037", second)];
    const words = [word(firstIsNumber ? "2032" : "TotaI", [110, 104, 166, 116]), word("+", mark, "addition", 97),
      word(firstIsNumber ? "TotaI" : "2032", [200, 126, 245, 134], "second")];
    const comparison = compareLocatedPhotoText(lines.map(item => item.text).join("\n"), words, page, lines);
    const plans = planTextRetries(words, comparison, lines, page);
    const a = completeCrop(plans, words, [0, 1]), b = completeCrop(plans, words, [2]);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(plans[0]).toBe(firstIsNumber ? a : b);
    expect(encloses(a.bbox, lines[0].bbox)).toBe(true);
    expect(encloses(b.bbox, lines[1].bbox)).toBe(true);
    expect(intersects(a.bbox, b.bbox)).toBe(false);
  }
});

// A clearer reading agreeing with the reference can omit a mark at the
// edge. Keep both observations and the complete crop for human review.
it("keeps a missing plus in review when a closer reading corrects the label", () => {
  const words = [word("TotaI", [100, 100, 200, 120]), word("+", [198, 105, 204, 115], "addition", 97)];
  const [candidate] = planTextRetries(words, comparePageReading("Total", { words }, page), null, page);
  const closer = [{ ...words[0], text: "Total", confidence: 99 }];
  const result = applyTextRetries(words, [{ candidate, words: closer }]);
  expect(result.words).toEqual(closer);
  const comparison = comparePageReading("Total", result, page);
  expect(comparison.status).toBe("uncertain");
  expect(createReviewItems(comparison)).toMatchObject([{
    reason: "Conflicting readings", difference: { boxes: [candidate.bbox] },
    readings: [{ text: "TotaI +" }, { text: "Total" }],
  }]);
});

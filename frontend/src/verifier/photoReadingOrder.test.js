import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { insertObservedWords } from "./photoReadingOrder.js";
import { applyTextRetries } from "./photoOcrRetry.js";
import { comparePageReading } from "./photoReading.js";

const word = (text, x, y, width = 70, lineId = `line-${y}`) => ({ text, confidence: 96, lineId,
  bbox: { x0: x, y0: y, x1: x + width, y1: y + 20 } });
const crop = reading => ({ x0: Math.min(...reading.map(w => w.bbox.x0)) - 2,
  y0: Math.min(...reading.map(w => w.bbox.y0)) - 2,
  x1: Math.max(...reading.map(w => w.bbox.x1)) + 2,
  y1: Math.max(...reading.map(w => w.bbox.y1)) + 2 });
const replacement = reading => ({ candidate: { indices: [], bbox: crop(reading) }, words: reading });
const text = words => words.map(w => w.text);
const saved = JSON.parse(readFileSync(new URL("../../../tests/fixtures/ocr-reading-order/readings.json", import.meta.url), "utf8"));

describe("placing an independent reading in observed page order", () => {
  it.each([0, 1, 2])("recovers missing line %i without reordering other words", missing => {
    const lines = [word("First", 20, 100), word("Middle", 20, 200), word("Last", 20, 300)];
    const original = lines.filter((_, i) => i !== missing), reading = [lines[missing]];
    const inserted = insertObservedWords(original, reading, crop(reading));
    expect(inserted).toEqual(lines);
    expect(inserted.filter(w => original.includes(w))).toEqual(original);
  });

  it("places a recovered middle word between nearby words on the same line", () => {
    const before = word("Pay", 20, 100, 40), missing = word("only", 75, 100, 40), after = word("today", 130, 100, 60);
    const footer = word("End", 20, 300);
    const original = [before, after, footer];
    expect(insertObservedWords(original, [missing], crop([missing]))).toEqual([before, missing, after, footer]);
  });

  it("can establish the reading order of a first independently recovered line", () => {
    const reading = [word("New", 20, 100, 45), word("line", 75, 100, 40)];
    expect(insertObservedWords([], reading, crop(reading))).toEqual(reading);
  });

  it("keeps a column-major transcript unchanged when another line has no safe global slot", () => {
    const original = [word("Left-top", 20, 100), word("Left-bottom", 20, 300),
      word("Right-top", 400, 100), word("Right-bottom", 400, 300)];
    const reading = [word("Middle-left", 20, 200)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
    expect(text(original)).toEqual(["Left-top", "Left-bottom", "Right-top", "Right-bottom"]);
  });

  it("does not infer an insertion through a wide table or separate-column gap", () => {
    const original = [word("Label", 20, 100), word("Value", 400, 100),
      word("Next", 20, 300), word("Cell", 400, 300)];
    const reading = [word("Unplaced", 20, 200)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it("uses a clear local slot despite wide-gap header and footer rows elsewhere", () => {
    const header = [word("Header-left", 20, 20), word("Header-right", 400, 20)];
    const above = word("Above", 150, 100), below = word("Below", 150, 300);
    const footer = [word("Footer-left", 20, 400), word("Footer-right", 400, 400)];
    const original = [...header, above, below, ...footer], reading = [word("Recovered", 150, 200)];
    const inserted = insertObservedWords(original, reading, crop(reading));
    expect(inserted).toEqual([...header, above, ...reading, below, ...footer]);
    expect(inserted.filter(w => original.includes(w))).toEqual(original);
    expect(inserted.filter(w => original.includes(w)).every((w, i) => w === original[i])).toBe(true);
  });

  it("recovers a nearby same-line gap without changing a remote wide-gap row", () => {
    const header = [word("Header-left", 20, 20), word("Header-right", 400, 20)];
    const before = word("Pay", 20, 100, 40), after = word("today", 130, 100, 60);
    const reading = [word("only", 75, 100, 40)];
    expect(insertObservedWords([...header, before, after], reading, crop(reading)))
      .toEqual([...header, before, ...reading, after]);
  });

  it.each(["before", "after"])("rejects a new row immediately %s a wide-gap row", side => {
    const wide = [word("Label", 20, 200), word("Value", 400, 200)];
    const original = [word("First", 20, 100), ...wide, word("Last", 20, 300)];
    const reading = [word("Unplaced", 20, side === "before" ? 150 : 250)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it("does not insert even a nearby word into an observed wide-gap row", () => {
    const original = [word("Label", 20, 100), word("Value", 400, 100)];
    const reading = [word("Unplaced", 100, 100)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it("respects separately observed engine lines even when columns have a narrow gutter", () => {
    const original = [word("Left", 20, 100, 70, "left-1"), word("Right", 110, 100, 70, "right-1"),
      word("Below-left", 20, 300, 70, "left-2"), word("Below-right", 110, 300, 70, "right-2")];
    const reading = [word("Middle", 20, 200)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it("does not join a faraway same-baseline label onto a text line", () => {
    const original = [word("Text", 20, 100)];
    const reading = [word("Elsewhere", 400, 100)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  // A first or last row needs one horizontal anchor in the observed
  // words. A wide signed crop cannot supply overlap for a detached mark.
  it.each([100, 300])("uses observed overlap at the page boundary y=%i", y => {
    const existing = word("Record", 20, 200);
    const candidate = { indices: [], signedLine: true, signedText: "VOID",
      bbox: { x0: 20, y0: y - 2, x1: 165, y1: y + 22 } };
    const read = x => applyTextRetries([existing], [{ candidate, words: [word("VOID", x, y)] }]);
    const detached = read(90);
    expect(detached.words).toEqual([existing]);
    expect(detached.retryReviews).toMatchObject([{ readingOrder: true, observed: "VOID", boxes: [candidate.bbox] }]);
    const anchored = read(89);
    expect(text(anchored.words)).toEqual(y === 100 ? ["VOID", "Record"] : ["Record", "VOID"]);
    expect(anchored.retryReviews).toEqual([]);
  });

  it("requires a middle line to overlap the horizontal span of both neighboring rows", () => {
    const original = [word("Above", 20, 100), word("Below", 400, 300)];
    const reading = [word("Unanchored", 20, 200)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it("does not choose between overlapping readings", () => {
    const original = [word("720.00", 20, 100)], reading = [word("120.00", 20, 100)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it.each([
    undefined,
    { x0: NaN, y0: 100, x1: 50, y1: 120 },
    { x0: 50, y0: 100, x1: 20, y1: 120 },
    { x0: -1, y0: 100, x1: 50, y1: 120 },
  ])("requires finite complete observed coordinates (%j)", badBox => {
    const original = [{ ...word("Existing", 20, 100), bbox: badBox }];
    const reading = [word("Recovered", 20, 200)];
    expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
    expect(insertObservedWords([word("Existing", 20, 100)], [{ ...reading[0], bbox: badBox }], crop(reading))).toBeNull();
  });

  it("rejects a crop reading that extends outside its original-pixel crop", () => {
    const reading = [word("Outside", 20, 200)];
    expect(insertObservedWords([word("Existing", 20, 100)], reading,
      { ...crop(reading), x0: 30 })).toBeNull();
  });

  it("does not sort a reversed or multi-line crop into a more desirable transcript", () => {
    const original = [word("Existing", 20, 100)];
    const reversed = [word("Second", 140, 200), word("First", 20, 200)];
    const multiple = [word("First", 20, 200), word("Second", 20, 300)];
    for (const reading of [reversed, multiple]) expect(insertObservedWords(original, reading, crop(reading))).toBeNull();
  });

  it("does not duplicate exact words already observed at the same location", () => {
    const original = [word("Above", 20, 100), word("Recovered", 20, 200), word("Below", 20, 300)];
    const reading = [{ ...original[1], bbox: { ...original[1].bbox }, confidence: 99 }];
    expect(insertObservedWords(original, reading, crop(reading))).toBe(original);
  });
});

describe("new-region retry integration", () => {
  // A newly read region has no previous word index. Place it after ordinary
  // replacements by geometry. Appending it invents a page-ending insertion.
  it("aligns a recovered banner at its observed location without a signed layout", () => {
    const original = [word("Batch", 20, 536), word("2037", 100, 536),
      word("No", 20, 901), word("conditions", 100, 901), word("Footer", 20, 1500)];
    const reading = [word("Orientation", 20, 703), word("Complete", 100, 703)];
    const expected = "Batch 2037\nOrientation Complete\nNo conditions\nFooter";
    const dimensions = { width: 1344, height: 1704 };
    const compare = words => comparePageReading(expected, { words, corners: null }, dimensions);
    expect(compare([...original, ...reading]).differences).toHaveLength(2);
    const result = applyTextRetries(original, [replacement(reading)], compare);
    expect(text(result.words)).toEqual(["Batch", "2037", "Orientation", "Complete", "No", "conditions", "Footer"]);
    expect(compare(result.words).status).toBe("matches");
    expect(result.retryReviews).toEqual([]);
    expect(result.resolvedCrops).toHaveLength(1);
  });

  it("reconciles a missing line in the retained original reading without a tail insertion", () => {
    const original = [word("Above", 20, 100), word("Below", 20, 300)];
    const reading = [word("Recovered", 20, 200)];
    const dimensions = { width: 500, height: 500 }, expected = "Above Recovered Below";
    const compare = words => comparePageReading(expected, { words }, dimensions);
    const result = applyTextRetries(original, [replacement(reading)], compare);
    const comparison = comparePageReading(expected, { ...result, originalReading: original }, dimensions);
    expect(comparison.status).toBe("matches");
    expect(comparison.originalComparison.status).toBe("matches");
    expect(text(comparison.originalComparison.words)).toEqual(["Above", "Recovered", "Below"]);
  });

  it("retains original column evidence when reconciliation cannot place a resolved empty crop", () => {
    const original = [word("Left-top", 20, 100), word("Left-bottom", 20, 300),
      word("Right-top", 400, 100), word("Right-bottom", 400, 300)];
    const reading = [word("Recovered", 20, 200)], candidate = replacement(reading).candidate;
    const comparison = comparePageReading("Left-top Recovered Left-bottom Right-top Right-bottom", {
      words: [original[0], ...reading, ...original.slice(1)], originalReading: original,
      resolvedCrops: [{ candidate, before: [], after: reading }],
    }, { width: 800, height: 500 });
    expect(text(comparison.originalComparison.words)).toEqual(text(original));
    expect(comparison.originalComparison.differences).toContainEqual(expect.objectContaining({ expected: "Recovered", observed: "" }));
    expect(comparison.status).toBe("uncertain");
  });

  it("preserves a confidently read changed value when it is inserted into the right row", () => {
    const original = [word("Above", 20, 100), word("Below", 20, 300)];
    const reading = [word("120.00", 20, 200)];
    const result = applyTextRetries(original, [replacement(reading)]);
    const comparison = comparePageReading("Above 720.00 Below", result, { width: 500, height: 500 });
    expect(text(result.words)).toEqual(["Above", "120.00", "Below"]);
    expect(comparison.differences).toEqual([expect.objectContaining({ expected: "720.00", observed: "120.00" })]);
  });

  it("keeps ambiguous ink as a localized inspection without changing existing words", () => {
    const original = [word("Left-top", 20, 100), word("Left-bottom", 20, 300),
      word("Right-top", 400, 100), word("Right-bottom", 400, 300)];
    const reading = [word("Additional", 20, 200)];
    const result = applyTextRetries(original, [replacement(reading)]);
    expect(result.words).toEqual(original);
    expect(result.retryReviews).toEqual([{ readingOrder: true, original: "", observed: "Additional", boxes: [crop(reading)] }]);
    expect(result.resolvedCrops).toEqual([]);
  });

  it("retains an unlocated new reading for inspection instead of discarding its words", () => {
    const original = [word("Before", 20, 100)];
    const reading = [{ text: "Unlocated", confidence: 96 }];
    const bbox = { x0: 20, y0: 200, x1: 180, y1: 230 };
    const result = applyTextRetries(original, [{ candidate: { indices: [], bbox }, words: reading }]);
    expect(result.words).toEqual(original);
    expect(result.retryReviews).toEqual([{ readingOrder: true, original: "", observed: "Unlocated", boxes: [bbox] }]);
    expect(result.resolvedCrops).toEqual([]);
  });

  it("inserts multiple new lines by observed position regardless of retry processing order", () => {
    const original = [word("Start", 20, 100), word("End", 20, 400)];
    const first = [word("First", 20, 200)], second = [word("Second", 20, 300)];
    for (const readings of [[first, second], [second, first]]) {
      const result = applyTextRetries(original, readings.map(replacement));
      expect(text(result.words)).toEqual(["Start", "First", "Second", "End"]);
      expect(result.retryReviews).toEqual([]);
    }
  });

  it("counts a duplicate crop once and preserves an overlapping contradictory reading for review", () => {
    const original = [word("Start", 20, 100), word("End", 20, 300)];
    const reading = [word("720.00", 20, 200)], conflict = [word("120.00", 20, 200)];
    const result = applyTextRetries(original, [replacement(reading), replacement(reading), replacement(conflict)]);
    expect(text(result.words)).toEqual(["Start", "720.00", "End"]);
    expect(result.retryReviews).toEqual([expect.objectContaining({ readingOrder: true, observed: "120.00" })]);
  });

  // A free-standing mark beside the page has no established slot. A
  // recovered middle row needs horizontal overlap with both neighbors
  // after correction, even if the initial geometry suggested otherwise.
  it.each([[69, 70], [70, 69]])("checks final anchors when the lower word changes width from %i to %i", (oldWidth, width) => {
    const first = word("First", 20, 100), middle = word("VOID", 89, 200);
    const last = { ...word("Last", 20, 300, oldWidth), confidence: 40 };
    const corrected = word("Last", 20, 300, width);
    const result = applyTextRetries([first, last], [replacement([middle]),
      { candidate: { indices: [1], bbox: crop([last, corrected]) }, words: [corrected] }]);
    if (width === 70) {
      expect(result.words).toEqual([first, middle, corrected]);
      expect(result.retryReviews).toEqual([]);
    } else {
      expect(result.words).toEqual([first, corrected]);
      expect(result.retryReviews).toMatchObject([{ readingOrder: true, observed: "VOID", boxes: [crop([middle])] }]);
    }
  });

  it("places new words after ordinary replacements while preserving untouched word objects", () => {
    const first = word("First", 20, 100), last = word("Lest", 20, 300), middle = word("Middle", 20, 200);
    last.confidence = 40;
    const corrected = { ...last, text: "Last", confidence: 98 };
    const result = applyTextRetries([first, last], [replacement([middle]),
      { candidate: { indices: [1], bbox: crop([last]) }, words: [corrected] }]);
    expect(result.words).toEqual([first, middle, corrected]);
    expect(result.words[0]).toBe(first);
  });
});

it.each(saved.cases.filter(c => c.id.startsWith("challenge--letter")))("places the real independently recovered banner in $id", fixture => {
  const replacements = fixture.recovered.map(c => ({ candidate: { indices: [], bbox: c.bbox }, words: c.words }));
  const compare = words => comparePageReading(fixture.expected, { words, corners: null }, fixture.dimensions);
  const appended = [...fixture.words, ...fixture.recovered.flatMap(c => c.words)];
  expect(compare(appended).differences.some(d => !d.expected && /Complete/.test(d.observed))).toBe(true);
  const result = applyTextRetries(fixture.words, replacements, compare);
  const compared = compare(result.words);
  expect(compared.differences).toHaveLength(1);
  expect(compared.differences[0]).toMatchObject(fixture.id.endsWith("lowres")
    ? { expected: "year", observed: "vear:" } : { expected: "Orientation", observed: "" });
  expect(result.retryReviews).toEqual([]);
  expect(result.words.filter(w => fixture.words.includes(w))).toEqual(fixture.words);
});

it("retains the real widely separated tiny policy fragments as a localized inspection", () => {
  const fixture = saved.cases.find(c => c.id === "core--policy--standard--w006--a008--clean");
  const replacements = fixture.recovered.map(c => ({ candidate: { indices: [], bbox: c.bbox }, words: c.words }));
  const result = applyTextRetries(fixture.words, replacements);
  expect(result.words).toEqual(fixture.words);
  expect(result.retryReviews).toEqual([{ readingOrder: true, original: "", observed: "aved for", boxes: [fixture.recovered[0].bbox] }]);
  expect(result.resolvedCrops).toEqual([]);
});

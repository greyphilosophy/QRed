import { expect, it } from "vitest";
import { addSourceReadings } from "./sourceReadings.js";

// These are invented OCR observations, not text, coordinates, or pixels from
// a private document. The integration suite supplies actual recognition;
// these small fixtures isolate the source-fragment boundary decisions.
const body = "Inspection certificate 2037";
const bodyBox = { x: .1, y: .5, width: .7, height: .04 };
const word = (text, confidence, box, lineId = "graphic-row") => ({
  text, confidence, lineId,
  bbox: { x0: box[0], y0: box[1], x1: box[2], y1: box[3] },
});
const nativeReading = () => word(body, 98, [.11, .51, .7, .53], "body");
const clearLettering = () => [
  word("RIVER", 97, [.22, .1, .3, .12]),
  word("WORKSHOP", 96, [.31, .1, .46, .12]),
];

it.each([
  ["distant weak pictogram", "?", 54, [.05, .04, .09, .13]],
  ["distant confident pictogram", "7", 93, [.05, .04, .09, .13]],
  ["nearby tall weak pictogram", "?", 54, [.19, .04, .21, .16]],
  ["nearby tall confident pictogram", "7", 93, [.19, .04, .21, .16]],
])("keeps clear graphic lettering separate from an isolated %s sharing its OCR line ID", (_kind, mark, confidence, markBox) => {
  // Invented tall marks on a different baseline, both distant and close to
  // the name. Containing the lettering vertically must not make an isolated
  // mark's confidence or apparent digit belong to the name.
  const words = [word(mark, confidence, markBox),
    ...clearLettering(), nativeReading()];
  const before = structuredClone(words);
  const result = addSourceReadings(body, [bodyBox], words);

  const rows = result.text.split("\n");
  expect(rows).toContain("RIVER WORKSHOP");
  expect(rows.filter(row => row === body)).toHaveLength(1);
  const lettering = result.lines[rows.indexOf("RIVER WORKSHOP")];
  // The mark may be retained as a separate observation. This assertion does
  // not ask OCR assembly to decide what the pictogram actually depicts.
  expect(lettering.x).toBeGreaterThanOrEqual(.22);
  expect(lettering.y).toBeGreaterThanOrEqual(.1);
  expect(lettering.height).toBeLessThan(.03);
  expect(result.ocrReadings).toEqual([]);
  expect(words).toEqual(before);
});

it("retains a real inline digit in otherwise clear graphic lettering", () => {
  const result = addSourceReadings(body, [bodyBox], [
    word("RIVER", 97, [.22, .1, .3, .12]),
    word("WORKSHOP", 96, [.31, .1, .46, .12]),
    word("7", 93, [.47, .1, .485, .12]),
    nativeReading(),
  ]);
  expect(result.text.split("\n")).toEqual(["RIVER WORKSHOP 7", body]);
  expect(result.lines[0].x).toBe(.22);
  expect(result.lines[0].x + result.lines[0].width).toBeCloseTo(.485);
});

it("never repairs an uncertain phrase by silently dropping its inline negation", () => {
  const result = addSourceReadings(body, [bodyBox], [
    word("Do", 97, [.2, .1, .23, .12]),
    word("not", 54, [.24, .1, .28, .12]),
    word("enter", 96, [.29, .1, .36, .12]),
    nativeReading(),
  ]);
  // Omitting an uncertain whole phrase is a separate coverage problem. A
  // fragment fix must never turn its visible "Do not enter" into "Do enter".
  const added = result.text.split("\n").filter(line => line !== body);
  expect(added).not.toContain("Do enter");
  expect(added.every(line => !/\bDo\b|\benter\b/u.test(line) || /\bnot\b/u.test(line))).toBe(true);
  expect(result.text).toContain(body);
});

it.each([96, 54])("keeps a thin inline minus sign with its phrase at confidence %s", confidence => {
  const result = addSourceReadings(body, [bodyBox], [
    word("Total", 97, [.2, .1, .25, .12]),
    word("-", confidence, [.26, .109, .27, .111]),
    word("700", 96, [.28, .1, .32, .12]),
    nativeReading(),
  ]);
  // A short punctuation box is not evidence of a separate graphic fragment.
  // Splitting off a weak minus would incorrectly sign its value as positive.
  const added = result.text.split("\n").filter(line => line !== body);
  if (confidence >= 85) expect(added).toEqual(["Total - 700"]);
  expect(added.every(line => !/Total|700/u.test(line) || line.includes("-"))).toBe(true);
});

it.each([
  ["apostrophe", "'", [.285, .094, .29, .099]],
  ["period", ".", [.285, .117, .29, .121]],
  ["comma", ",", [.285, .121, .29, .126]],
])("keeps a small inline %s attached at its own vertical position", (_kind, mark, markBox) => {
  for (const confidence of [96, 54]) {
    const result = addSourceReadings(body, [bodyBox], [
      word("RIVER", 97, [.2, .1, .28, .12]),
      word(mark, confidence, markBox),
      word("WORKSHOP", 96, [.3, .1, .45, .12]),
      nativeReading(),
    ]);
    const added = result.text.split("\n").filter(line => line !== body);
    if (confidence >= 85) expect(added).toEqual([`RIVER ${mark} WORKSHOP`]);
    expect(added.every(line => !/RIVER|WORKSHOP/u.test(line) || line.includes(mark))).toBe(true);
  }
});

it("keeps mixed-size lettering together when it shares a baseline", () => {
  const result = addSourceReadings(body, [bodyBox], [
    word("Large", 97, [.1, .06, .2, .12]),
    word("small", 96, [.21, .1, .3, .12]),
    nativeReading(),
  ]);
  expect(result.text.split("\n")).toEqual(["Large small", body]);
});

it.each([
  ["superscript digit", "10", "2", [.285, .094, .29, .099]],
  ["subscript digit", "H", "2", [.285, .121, .29, .126]],
  ["superscript index", "x", "n", [.285, .094, .29, .099]],
])("does not omit a weak %s while signing the base expression", (_kind, base, script, scriptBox) => {
  for (const confidence of [96, 54]) {
    const result = addSourceReadings(body, [bodyBox], [
      word("Formula", 97, [.1, .1, .23, .12]),
      word(base, 97, [.24, .1, .28, .12]),
      word(script, confidence, scriptBox),
      word("units", 96, [.3, .1, .45, .12]),
      nativeReading(),
    ]);
    const added = result.text.split("\n").filter(line => line !== body);
    if (confidence >= 85) expect(added).toEqual([`Formula ${base} ${script} units`]);
    expect(added.every(line => !/Formula|units/u.test(line) || line.split(" ").includes(script))).toBe(true);
  }
});

// Apply the isolated-glyph filter before splitting. A legitimate value,
// grade or sign must not disappear merely because it is far from its label.
it.each(["7", "-7"])("preserves the numeric value %s after separating a distant graphic field", value => {
  const result = addSourceReadings(body, [bodyBox], [
    word("Count", 97, [.1, .1, .2, .12]),
    word(value, 96, [.6, .1, .63, .12]),
    nativeReading(),
  ]);
  const rows = result.text.split("\n");
  expect(rows).toEqual(["Count", value, body]);
  expect(result.lines[rows.indexOf(value)].x).toBe(.6);
});

it("preserves a distant one-letter field value after separating its graphic label", () => {
  const result = addSourceReadings(body, [bodyBox], [
    word("Grade", 97, [.1, .1, .2, .12]),
    word("A", 96, [.6, .1, .63, .12]),
    nativeReading(),
  ]);
  expect(result.text.split("\n")).toEqual(["Grade", "A", body]);
  expect(result.lines[1].x).toBe(.6);
});

it("does not promote unrelated glyph-only engine rows into source lettering", () => {
  const result = addSourceReadings(body, [bodyBox], [
    word("7", 97, [.1, .1, .12, .12], "digit"),
    word("A", 96, [.1, .2, .12, .22], "letter"),
    word("|", 98, [.1, .3, .12, .32], "mark"),
    nativeReading(),
  ]);
  expect(result.text).toBe(body);
  expect(result.lines).toEqual([bodyBox]);
});

// Exclude any partial overlap too: a native word protruding from its
// nominal PDF line box must not be signed a second time as artwork.
it("does not sign native text a second time when an OCR box protrudes outside its native line", () => {
  const result = addSourceReadings(body, [bodyBox], [
    ...clearLettering(),
    // Its center is outside the native box, but the word still overlaps it.
    // Recovering uncovered graphic fragments must preserve this exclusion.
    word(body, 98, [.02, .505, .15, .535], "body"),
  ]);
  expect(result.text.split("\n")).toEqual(["RIVER WORKSHOP", body]);
  expect(result.lines).toHaveLength(2);
});

it("keeps a native-text exclusion as a break between graphic fragments sharing one line ID", () => {
  const native = { x: .3, y: .5, width: .3, height: .04 };
  const result = addSourceReadings(body, [native], [
    word("RIVER", 97, [.1, .505, .2, .525]),
    word(body, 98, [.31, .505, .59, .525]),
    word("WORKSHOP", 96, [.7, .505, .85, .525]),
  ]);
  expect(result.text.split("\n")).toEqual(["RIVER", body, "WORKSHOP"]);
  expect(result.lines).toHaveLength(3);
});

it("keeps two separate occurrences of a graphic name at their own locations", () => {
  const result = addSourceReadings(body, [bodyBox], [
    ...clearLettering(), nativeReading(),
    word("RIVER", 97, [.22, .8, .3, .82], "footer"),
    word("WORKSHOP", 96, [.31, .8, .46, .82], "footer"),
  ]);
  expect(result.text.split("\n")).toEqual(["RIVER WORKSHOP", body, "RIVER WORKSHOP"]);
  expect(result.lines.map(line => line.y)).toEqual([.1, .5, .8]);
});

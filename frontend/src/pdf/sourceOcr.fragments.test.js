import { expect, it } from "vitest";
import { addSourceReadings } from "./sourceOcr.js";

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
  ["weak pictogram", "?", 54],
  ["confident pictogram", "7", 93],
])("keeps clear graphic lettering separate from an isolated %s sharing its OCR line ID", (_kind, mark, confidence) => {
  // The logo mark is four times taller than the lettering, on a different
  // baseline, and separated by more than six letter heights. A shared engine
  // line ID must not make its confidence or apparent digit belong to the name.
  const words = [word(mark, confidence, [.05, .04, .09, .13]),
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

it("keeps two separate occurrences of a graphic name at their own locations", () => {
  const result = addSourceReadings(body, [bodyBox], [
    ...clearLettering(), nativeReading(),
    word("RIVER", 97, [.22, .8, .3, .82], "footer"),
    word("WORKSHOP", 96, [.31, .8, .46, .82], "footer"),
  ]);
  expect(result.text.split("\n")).toEqual(["RIVER WORKSHOP", body, "RIVER WORKSHOP"]);
  expect(result.lines.map(line => line.y)).toEqual([.1, .5, .8]);
});

import { expect, it } from "vitest";
import { addSourceReadings } from "../pdf/sourceReadings.js";
import { decodePageEvidence, encodePageEvidence } from "../pageEvidence.js";
import { comparePageReading } from "./photoReading.js";
import { assignPhotoLines, compareLocatedPhotoText } from "./photoTextLayout.js";
import { createReviewItems } from "./reviewFindings.js";

const dimensions = { width: 1000, height: 1000 };
const corners = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }];
const oversized = { x0: 0, y0: 500, x1: 1000, y1: 740 };

function fixture(native, baseline, change = () => {}) {
  const texts = ["Distinctive top anchor", "Independent middle anchor", native, "Distinctive bottom anchor"];
  const boxes = [.1, .4, .6, .85].map(y => ({ x: .1, y, width: .5, height: .04 }));
  const source = texts.map((text, i) => ({ text: i === 2 ? baseline : text, lineId: i, confidence: 99,
    bbox: { x0: .1, y0: boxes[i].y, x1: .6, y1: boxes[i].y + .04 } }));
  const signed = addSourceReadings(texts.join("\n"), boxes, source);
  expect(signed.ocrReadings).toEqual([{ line: 2, observed: baseline }]);
  const evidence = decodePageEvidence(encodePageEvidence({ ...dimensions, text: signed.text,
    ocrReadings: signed.ocrReadings, layout: { mode: 3, lines: signed.lines } }));
  const words = source.map(({ bbox, ...word }) => ({ ...word,
    bbox: Object.fromEntries(Object.entries(bbox).map(([key, value]) => [key, value * 1000])) }));
  change(words, evidence);
  return comparePageReading(evidence.text, { words, corners }, dimensions, evidence);
}

// A repeated ambiguous number still needs visual review. A different
// reading on the same line gets no exception.
it.each([["Amount 100", "Amount 900", "number"], ["Room number", "Room nurnber", "sourceOcr"]])(
  "retains review for a repeated, correctly located reading of %s", (native, baseline, review) => {
    const result = fixture(native, baseline);
    expect(result).toMatchObject({ status: "uncertain", differentCount: 0 });
    expect(result.differences).toEqual([expect.objectContaining({ review, sourceReading: baseline })]);
    expect(createReviewItems(result)).toHaveLength(1);
  });

it("keeps an oversized numeric observation as a difference even when its wording repeats", () => {
  const result = fixture("Amount 100", "Amount 900", words => { words[2].bbox = oversized; });
  expect(result).toMatchObject({ status: "differences", lineAware: true });
  expect(result.differences).toEqual([expect.objectContaining({ expected: "100", observed: "Amount 900" })]);
  expect(result.differences[0].review).toBeUndefined();
  expect(result.differences[0].sourceReading).toBeUndefined();
  expect(createReviewItems(result)).toHaveLength(1);
});

it("resolves a repeated colon omission only with a correctly located observation", () => {
  const normal = fixture("Custom Ref. :", "Custom Ref.");
  expect(normal).toMatchObject({ status: "matches", differences: [] });
  expect(createReviewItems(normal)).toEqual([]);
  const oversizedReading = fixture("Custom Ref. :", "Custom Ref.", words => { words[2].bbox = oversized; });
  expect(oversizedReading.status).toBe("differences");
  expect(oversizedReading.differences).toEqual([expect.objectContaining({ expected: ":", observed: "" })]);
  expect(createReviewItems(oversizedReading)).toHaveLength(1);
});

it.each([
  { x0: -1, y0: 600, x1: 600, y1: 640 },
  { x0: -10, y0: 600, x1: 1010, y1: 640 },
  { x0: 100, y0: 620, x1: 600, y1: 620 },
  { x0: 600, y0: 600, x1: 100, y1: 640 },
  { x0: 100, y0: NaN, x1: 600, y1: 640 },
  undefined,
])("retains missing punctuation when the OCR box is invalid: %j", bbox => {
  const result = fixture("Custom Ref. :", "Custom Ref.", words => { words[2].bbox = bbox; });
  expect(result.status).not.toBe("matches");
  expect(result.differences.some(d => d.expected.includes(":"))).toBe(true);
  expect(result.differences.every(d => d.sourceReading === undefined)).toBe(true);
  expect(createReviewItems(result).length).toBeGreaterThan(0);
});

it("does not use a baseline when the observed center belongs to two signed lines", () => {
  const result = fixture("Custom Ref. :", "Custom Ref.", (_words, evidence) => {
    evidence.text += "\nAdjacent field";
    evidence.layout.lines.push({ x: .2, y: .61, width: .3, height: .04 });
  });
  expect(result.lineAware).toBe(true);
  const missingColon = result.differences.find(d => d.expected === ":");
  expect(missingColon).toBeTruthy();
  expect(missingColon.review).toBeUndefined();
  expect(missingColon.sourceReading).toBeUndefined();
});

// A center inside the row permits assignment, but a repeated source
// reading needs at least half of every valid word box inside the polygon.
it("keeps a missing colon in review just below half coverage", () => {
  const line = { text: "Custom Ref. :", sourceReading: "Custom Ref.",
    polygon: [{ x: 100, y: 600 }, { x: 600, y: 600 }, { x: 600, y: 640 }, { x: 100, y: 640 }],
    bbox: { x0: 100, y0: 600, x1: 600, y1: 640 } };
  const read = y1 => compareLocatedPhotoText(line.text, [
    { text: "Custom", confidence: 99, bbox: { x0: 120, y0: 610, x1: 180, y1: 630 } },
    { text: "Ref.", confidence: 99, bbox: { x0: 190, y0: 580, x1: 240, y1 } },
  ], dimensions, [line]);
  expect(read(659).differences).toEqual([]);
  expect(read(660).differences).toEqual([]);
  expect(read(661).differences).toEqual([expect.objectContaining({ expected: ":", observed: "" })]);
});

// Overlapping signed rows must not reuse one observed word twice. Assign
// it once to the nearer row and retain the ambiguity for review.
it("assigns one shared word only to the closer of two overlapping rows", () => {
  const rows = [600, 620].map(y => ({
    polygon: [{ x: 100, y }, { x: 600, y }, { x: 600, y: y + 40 }, { x: 100, y: y + 40 }],
    bbox: { x0: 100, y0: y, x1: 600, y1: y + 40 },
  }));
  const assigned = assignPhotoLines(rows, [{ text: "PAID", bbox: { x0: 120, y0: 630, x1: 180, y1: 640 } }]);
  expect(assigned.map(row => row.wordIndices)).toEqual([[], [0]]);
  expect(assigned[1].ambiguousAssignment).toBe(true);
});

it("checks the projected polygon rather than its much larger enclosing rectangle", () => {
  const line = { text: "Custom Ref. :", sourceReading: "Custom Ref.",
    polygon: [{ x: 100, y: 100 }, { x: 600, y: 600 }, { x: 610, y: 590 }, { x: 110, y: 90 }],
    bbox: { x0: 100, y0: 90, x1: 610, y1: 600 } };
  const read = bbox => compareLocatedPhotoText(line.text,
    [{ text: "Custom Ref.", confidence: 99, bbox }], dimensions, [line]);
  expect(read({ x0: 345, y0: 335, x1: 355, y1: 345 }).differences).toEqual([]);
  const result = read({ x0: 300, y0: 290, x1: 400, y1: 390 });
  expect(result.differences).toEqual([expect.objectContaining({ expected: ":", observed: "" })]);
});

it("checks location before applying the source-based vertical-stroke exception", () => {
  const line = { text: "I agree that I am responsible", sourceReading: "| agree that | am responsible",
    polygon: [{ x: 100, y: 600 }, { x: 600, y: 600 }, { x: 600, y: 640 }, { x: 100, y: 640 }],
    bbox: { x0: 100, y0: 600, x1: 600, y1: 640 } };
  const words = line.sourceReading.split(" ").map((text, i) => ({ text, confidence: 95,
    bbox: { x0: 110 + i * 60, y0: 610, x1: 110 + i * 60 + (text === "|" ? 3 : 45), y1: 630 } }));
  const read = () => compareLocatedPhotoText(line.text, words, dimensions, [line]);
  expect(read().differences).toEqual([]);
  words[0].bbox = { ...words[0].bbox, y0: 560, y1: 660 };
  expect(read().differences.map(d => d.expected)).toEqual(["I", "I"]);
});

// A valid repeated reading in one region must never hide additions elsewhere.
it("retains additions, changed digits, and missing text beside a valid repeated reading", () => {
  const added = fixture("Amount 100", "Amount 900", words => {
    words.push({ text: "PAID", confidence: 99, bbox: { x0: 700, y0: 700, x1: 800, y1: 740 } });
  });
  expect(added.status).toBe("differences");
  expect(added.differences.find(d => d.observed === "PAID")?.review).toBeUndefined();
  for (const observed of ["Amount 800", "Amount", "Amount 900 extra"]) {
    const changed = fixture("Amount 100", "Amount 900", words => { words[2].text = observed; });
    expect(changed.status).toBe("differences");
    expect(changed.differences.every(d => d.sourceReading === undefined)).toBe(true);
  }
});

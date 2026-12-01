import { describe, expect, it } from "vitest";
import { decodePageEvidence, encodePageEvidence } from "../pageEvidence.js";
import { comparePageReading } from "./photoReading.js";
import { signedPhotoLayout } from "./photoTextLayout.js";

const size = { width: 1000, height: 1400 };
const fullPage = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1400 }, { x: 0, y: 1400 }];
const innerFrame = [{ x: 100, y: 140 }, { x: 900, y: 140 }, { x: 900, y: 1260 }, { x: 100, y: 1260 }];

function fixture() {
  const text = "Invoice reference ABC123\nItem Charge Credit\nRoom 125.50 0.00\nTax 5.25 0.00\nPayment due Friday\nDocument reference XYZ789";
  const boxes = [.08, .2, .3, .4, .65, .85].map(y => ({ x: .1, y, width: .8, height: .02 }));
  const evidence = decodePageEvidence(encodePageEvidence({ text, ...size, layout: { mode: 3, lines: boxes } }));
  const words = text.split("\n").flatMap((line, row) => line.split(" ").map((text, col, list) => {
    const x = ((.1 + .8 * (col + .5) / list.length) * .94 + .03) * size.width;
    const y = ((boxes[row].y + .01) * .94 + .025) * size.height;
    return { text, confidence: 97, lineId: row, bbox: { x0: x - 50, x1: x + 50, y0: y - 11, y1: y + 11 } };
  }));
  return { text, evidence, words };
}

describe.each([["missing page edges", undefined], ["an inner frame", innerFrame]])("photo alignment with %s", (_, corners) => {
  it("recovers shuffled OCR order using independently read anchors and signed positions", () => {
    const f = fixture(), words = [...f.words].sort((a, b) => b.lineId - a.lineId);
    const result = comparePageReading(f.text, { words, corners }, size, f.evidence);
    expect(result).toMatchObject({ status: "matches", lineAware: true, differences: [] });
    expect(signedPhotoLayout(f.text, f.evidence, corners, size, words).lines)
      .toEqual(signedPhotoLayout(f.text, f.evidence, fullPage, size, words).lines);
  });

  it("keeps swapped amounts in their original rows instead of matching them elsewhere", () => {
    const f = fixture();
    const words = f.words.map(w => ({ ...w, text: w.text === "125.50" ? "5.25" : w.text === "5.25" ? "125.50" : w.text }));
    const result = comparePageReading(f.text, { words, corners }, size, f.evidence);
    expect(result).toMatchObject({ status: "differences", lineAware: true });
    expect(result.differences).toContainEqual(expect.objectContaining({ context: "Room 125.50 0.00", observed: "5.25" }));
    expect(result.differences).toContainEqual(expect.objectContaining({ context: "Tax 5.25 0.00", observed: "125.50" }));
  });

  it("locates missing lines and preserves additions outside the signed text", () => {
    const f = fixture();
    const words = [...f.words.filter(w => w.lineId !== 2),
      { text: "Paid", confidence: 99, lineId: "extra", bbox: { x0: 20, y0: 700, x1: 80, y1: 722 } }];
    const result = comparePageReading(f.text, { words, corners }, size, f.evidence);
    expect(result).toMatchObject({ status: "differences", lineAware: true });
    expect(result.differences).toContainEqual(expect.objectContaining({
      expected: "Room 125.50 0.00", observed: "", boxes: [expect.any(Object)],
    }));
    expect(result.differences).toContainEqual(expect.objectContaining({ expected: "", observed: "Paid", outsideSignedLines: true }));
  });

  it("keeps an uncertain new digit reading visible", () => {
    const f = fixture();
    const words = f.words.map(w => w.text === "125.50" ? { ...w, text: "925.50", confidence: 40 } : w);
    const result = comparePageReading(f.text, { words, corners }, size, f.evidence);
    expect(result.lineAware).toBe(true);
    expect(result.status).not.toBe("matches");
    expect(result.differences).toContainEqual(expect.objectContaining({ expected: "125.50", observed: "925.50" }));
  });

  it("rejects sparse, narrow-spread and duplicated anchors", () => {
    const f = fixture();
    for (const words of [f.words.filter(w => w.lineId === 0 || w.lineId === 5),
      f.words.filter(w => w.lineId < 4), [...f.words, ...f.words.map(w => ({ ...w, lineId: `copy-${w.lineId}` }))]]) {
      expect(signedPhotoLayout(f.text, f.evidence, corners, size, words)).toBeNull();
    }
  });

  it("rejects a different page aspect, coarse locations and invalid dimensions", () => {
    const f = fixture();
    expect(signedPhotoLayout(f.text, f.evidence, corners, { ...size, height: 1800 }, f.words)).toBeNull();
    for (const mode of [1, 2]) expect(signedPhotoLayout(f.text,
      { ...f.evidence, layout: { ...f.evidence.layout, mode } }, corners, size, f.words)).toBeNull();
    for (const width of [0, -1, NaN, Infinity]) expect(signedPhotoLayout(f.text, f.evidence, corners,
      { ...size, width }, f.words)).toBeNull();
  });
});

it("does not infer image bounds without any independently read text", () => {
  const f = fixture();
  expect(signedPhotoLayout(f.text, f.evidence, null, size, [])).toBeNull();
});

it("locates a heading beside an address despite a different OCR column order", () => {
  const text = "Example Guest\n123 Example Street\nExample City\nUnited States\nINVOICE\nPayment due Friday\nDocument reference XYZ789";
  const boxes = [
    ...[.1, .15, .2, .25].map(y => ({ x: .05, y, width: .3, height: .03 })),
    { x: .7, y: .1, width: .2, height: .03 },
    { x: .1, y: .65, width: .8, height: .03 },
    { x: .1, y: .85, width: .8, height: .03 },
  ];
  const evidence = decodePageEvidence(encodePageEvidence({ text, ...size, layout: { mode: 3, lines: boxes } }));
  const rows = text.split("\n").map((text, i) => ({ text, confidence: 99, lineId: i,
    bbox: { x0: boxes[i].x * size.width, x1: (boxes[i].x + boxes[i].width) * size.width,
      y0: boxes[i].y * size.height, y1: (boxes[i].y + boxes[i].height) * size.height } }));
  const words = [rows[0], rows[4], rows[1], rows[2], rows[3], rows[5], rows[6]];
  expect(comparePageReading(text, { words }, size, evidence)).toMatchObject({ status: "matches", lineAware: true, differences: [] });
  const missing = comparePageReading(text, { words: words.filter(w => w.lineId !== 3) }, size, evidence);
  expect(missing.differences).toEqual([expect.objectContaining({ expected: "United States", observed: "", boxes: [expect.any(Object)] })]);
});

it("retains an independently supported detected border when the photograph has a different aspect", () => {
  const f = fixture(), dimensions = { width: 1400, height: 1800 };
  const corners = fullPage.map(p => ({ x: p.x + 200, y: p.y + 200 }));
  const words = f.words.map(w => ({ ...w, bbox: { x0: w.bbox.x0 + 200, x1: w.bbox.x1 + 200,
    y0: w.bbox.y0 + 200, y1: w.bbox.y1 + 200 } }));
  expect(comparePageReading(f.text, { words, corners }, dimensions, f.evidence))
    .toMatchObject({ status: "matches", lineAware: true, differences: [] });
  expect(signedPhotoLayout(f.text, f.evidence, null, dimensions, words)).toBeNull();
});

import { expect, it } from "vitest";
import { navigationPanelOverlaps } from "./photoNavigationOverlap.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";

const dimensions = { width: 600, height: 800 }, options = { pageNumber: 1 };
const corners = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 800 }, { x: 0, y: 800 }];
const box = (x0, y0, width, height) => ({ x0, y0, x1: x0 + width, y1: y0 + height });
const polygon = b => [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
const word = (text, bbox, extra = {}) => ({ text, bbox, confidence: 97, ...extra });

// Controlled optical metadata isolates the comparison contract. The separate
// navigation-ink and fresh-sealing tests exercise actual PDF pixels/decoding.
function code(x = 400, y = 500, proof = true) {
  const quiet = 72 * 4 / 29, b = box(x + quiet, y + quiet, 72 - 2 * quiet, 72 - 2 * quiet);
  return { ...b, kind: "navigation", symbol: { data: "HTTPS://QRED.ORG", version: 1,
    location: Object.fromEntries(["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"]
      .map((key, i) => [key, polygon(b)[i]])) }, ...(proof ? { confirmedNavigationInk: box(x, y, 72, 72) } : {}) };
}
const panel = box(366, 492, 140, 104);
function fixture(target = box(420, 530, 20, 18)) {
  const rows = [{ text: "Start", bbox: box(60, 80, 160, 20) }, { text: "7", bbox: target },
    { text: "End", bbox: box(60, 700, 160, 20) }];
  const expected = rows.map(row => row.text).join("\n");
  const evidence = { text: expected, width: 300, height: 400, layout: { mode: 3,
    lines: rows.map(({ bbox: b }) => ({ x: b.x0 / dimensions.width, y: b.y0 / dimensions.height,
      width: (b.x1 - b.x0) / dimensions.width, height: (b.y1 - b.y0) / dimensions.height })) } };
  return { expected, evidence, words: rows.map(row => word(row.text, row.bbox)),
    layout: { lines: rows.map(row => ({ ...row, polygon: polygon(row.bbox) })) } };
}
function caption(x = 400, y = 500, confirmed = false) {
  return [word("Verify", box(x - 20, y + 80, 38, 14)), word("at", box(x + 23, y + 80, 12, 14)),
    word("qred.org", box(x + 41, y + 80, 54, 14))]
    .map(item => ({ ...item, confirmedNavigationCaption: confirmed }));
}
const compare = (f, reading, evidence = f.evidence, opts = options) =>
  comparePageReading(f.expected, { words: f.words, codes: [code()], corners, ...reading }, dimensions, evidence, opts);

it("requires a located review even when QR-shaped OCR agrees with the hidden signed digit", () => {
  const f = fixture(), result = compare(f, { words: [...f.words, ...caption(400, 500, true)] });
  expect(result).toMatchObject({ status: "uncertain", lineAware: true, differences: [], markings: [] });
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7 Verify at qred.org", boxes: [panel] }]);
  expect(createReviewItems(result)).toEqual([expect.objectContaining({ reason: "QRed mark overlaps text",
    inspection: true, difference: expect.objectContaining({ expected: "7", boxes: [panel] }) })]);
});

it.each([
  ["white backing beside the QR", box(370, 530, 18, 16)],
  ["top backing above the quiet zone", box(430, 494, 18, 4)],
  ["caption band below the QR", box(480, 580, 20, 14)],
])("checks the full panel, including its %s", (_, target) => {
  const result = compare(fixture(target));
  expect(result).toMatchObject({ status: "uncertain", lineAware: true, differences: [] });
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7", boxes: [panel] }]);
});

it("accounts for the same marking observations once while retaining the ordinary missing-text finding", () => {
  const f = fixture(), artifact = word("o~", box(420, 530, 30, 18));
  const result = compare(f, { words: [f.words[0], f.words[2], artifact, ...caption()] });
  expect(result).toMatchObject({ status: "differences", lineAware: true, markings: [] });
  expect(result.navigationOverlaps[0]).toEqual({ expected: "7", observed: "o~ Verify at qred.org", boxes: [panel] });
  const items = createReviewItems(result);
  expect(items.filter(item => item.reason === "QRed mark overlaps text")).toHaveLength(1);
  expect(items.some(item => item.reason === "QRed marking")).toBe(false);
  expect(items.some(item => item.difference.expected === "7" && item.difference.observed === "")).toBe(true);
});

it.each(["not", "2", "-"])("keeps an added %s in the panel's white margin independently reviewable", text => {
  const f = fixture(), extra = word(text, box(370, 540, 20, 12), { confidence: 30 });
  const result = compare(f, { words: [...f.words, extra, ...caption()] });
  expect(result.navigationOverlaps).toHaveLength(1);
  expect(result.differences.some(d => d.observed === text && !d.expected)).toBe(true);
  expect(createReviewItems(result).some(item => item.difference.observed === text)).toBe(true);
});

it("allows a canonical panel moved to a text-free location without claiming its placement is authenticated", () => {
  const f = fixture(), moved = code(400, 580), glyph = word("o~", box(420, 610, 30, 18));
  const result = compare(f, { codes: [moved], words: [...f.words, glyph, ...caption(400, 580, true)] });
  expect(result).toMatchObject({ status: "matches", lineAware: true, navigationOverlaps: [], differences: [], markings: [] });
  expect(createReviewItems(result)).toEqual([]);
});

it("checks duplicated decoded links even when exact artwork confirmation is unavailable", () => {
  const f = fixture();
  const covered = navigationPanelOverlaps(f.layout, [code(400, 580, false), code(400, 500, false)], dimensions, options);
  expect(covered).toHaveLength(1);
  expect(covered[0].expected).toBe("7");
  for (const key of ["x0", "y0", "x1", "y1"]) expect(covered[0].boxes[0][key]).toBeCloseTo(panel[key], 8);
  expect(navigationPanelOverlaps(f.layout, [code(), code()], dimensions, options)).toHaveLength(1);
  expect(navigationPanelOverlaps(f.layout, [code(), code(410, 500, false)], dimensions, options)).toHaveLength(2);
});

it("warns when the visible backing of a partly off-page panel covers a matching signed reading", () => {
  const f = fixture(box(5, 530, 20, 18));
  const result = compare(f, { codes: [code(10, 500)] });
  expect(result).toMatchObject({ status: "uncertain", lineAware: true, differences: [] });
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7", boxes: [box(0, 492, 116, 104)] }]);
  expect(createReviewItems(result)[0].reason).toBe("QRed mark overlaps text");
});

it("warns for the actual decoded symbol when a copied QR is rotated 90 degrees over matching signed text", () => {
  const f = fixture(), rotated = code(400, 500, false), keys = Object.keys(rotated.symbol.location);
  const points = Object.values(rotated.symbol.location);
  rotated.symbol.location = Object.fromEntries(keys.map((key, i) => [key, points[(i + 1) % 4]]));
  const result = compare(f, { codes: [rotated] });
  const { x0, y0, x1, y1 } = rotated;
  expect(result).toMatchObject({ status: "uncertain", lineAware: true, differences: [] });
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7", boxes: [{ x0, y0, x1, y1 }] }]);
  expect(createReviewItems(result)[0].reason).toBe("QRed mark overlaps text");
  expect(rotated.confirmedNavigationInk).toBeUndefined();
});

it("warns for a decoded symbol whose quiet zone is clipped while OCR agrees with its hidden signed digit", () => {
  const f = fixture(box(10, 530, 20, 18)), clipped = code(-8, 500, false);
  const { x0, y0, x1, y1 } = clipped;
  expect(x0).toBeGreaterThan(0); // Decoded modules are on-page; part of the quiet zone is not.
  const result = compare(f, { codes: [clipped] });
  expect(result).toMatchObject({ status: "uncertain", lineAware: true, differences: [] });
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7", boxes: [{ x0, y0, x1, y1 }] }]);
  expect(createReviewItems(result)[0].reason).toBe("QRed mark overlaps text");
  expect(clipped.confirmedNavigationInk).toBeUndefined();
});

it("retains a located obstruction from a reliable first reading if the later reading cannot register the page", () => {
  const f = fixture(), later = f.words.map((item, i) => i === 1 ? item : { ...item, text: i === 0 ? "Statt" : "Encl" });
  const result = compare(f, { words: later, originalReading: f.words });
  expect(result.lineAware).not.toBe(true);
  expect(result.originalComparison.lineAware).toBe(true);
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7", boxes: [panel] }]);
  expect(createReviewItems(result).filter(item => item.reason === "QRed mark overlaps text")).toHaveLength(1);
  expect(result.differences.some(d => d.observed.includes("Statt"))).toBe(true);
});

it.each(["not", "2", "-"])("retains first-reading-only %s when one overlap warning accounts for both readings", text => {
  const f = fixture(box(370, 530, 18, 16)), originalExtra = word(text, box(420, 540, 20, 12), { confidence: 30 });
  const result = compare(f, { codes: [code(400, 500, false)], originalReading: [...f.words, originalExtra] });
  expect(result).toMatchObject({ status: "uncertain", lineAware: true, differences: [], markings: [] });
  expect(result.originalComparison).toMatchObject({ lineAware: true, differences: [], markings: [] });
  const readings = [{ label: "First reading", text: `7 ${text}` }, { label: "Current reading", text: "7" }];
  expect(result.navigationOverlaps).toEqual([{ expected: "7", observed: "7", boxes: [panel], readings }]);
  const items = createReviewItems(result);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ reason: "QRed mark overlaps text", readings,
    difference: { expected: "7", observed: "7", boxes: [panel] } });
});

it.each([undefined, 1, 2])("preserves sequence comparison without trustworthy mode-3 registration (mode %s)", mode => {
  const f = fixture(), evidence = mode === undefined ? undefined : { ...f.evidence, layout: { ...f.evidence.layout, mode } };
  const changed = f.words.map((item, i) => i === 1 ? { ...item, text: "2" } : item);
  // An all-white thumbnail is intentionally irrelevant to this decision.
  const supplied = evidence && { ...evidence, visual: { codebook: 1, rows: 2, columns: 2, indices: new Uint8Array(4).fill(15) } };
  const result = comparePageReading(f.expected, { words: changed, codes: [code()], corners }, dimensions, supplied, options);
  expect(result.navigationOverlaps).toEqual([]);
  expect(result.lineAware).not.toBe(true);
  expect(result.status).toBe("differences");
  expect(createReviewItems(result).some(item => item.difference.expected === "7")).toBe(true);
});

it("does not infer a panel from a caption alone, another page, or malformed decoded geometry", () => {
  const f = fixture();
  for (const pageNumber of [undefined, 0, 2])
    expect(navigationPanelOverlaps(f.layout, [code()], dimensions, { pageNumber })).toEqual([]);
  const changed = edit => { const value = structuredClone(code()); edit(value); return value; };
  const invalid = [
    { ...code(), symbol: undefined },
    changed(value => { value.symbol.data = "HTTPS://EXAMPLE.ORG"; }),
    changed(value => { value.symbol.version = 2; }),
    changed(value => { delete value.symbol.location.topLeftCorner; }),
    changed(value => { value.symbol.location.topRightCorner = value.symbol.location.topLeftCorner; }),
    changed(value => { [value.symbol.location.topRightCorner, value.symbol.location.bottomRightCorner] =
      [value.symbol.location.bottomRightCorner, value.symbol.location.topRightCorner]; }),
    changed(value => { value.symbol.location.bottomRightCorner.x = Infinity; }),
    changed(value => { value.symbol.location.topLeftCorner.x = -1; }),
  ];
  for (const candidate of invalid) expect(navigationPanelOverlaps(f.layout, [candidate], dimensions, options)).toEqual([]);
  expect(navigationPanelOverlaps(null, [code()], dimensions, options)).toEqual([]);
  expect(navigationPanelOverlaps(f.layout, [], dimensions, options)).toEqual([]);
});

it("does not use malformed artwork-proof bounds to enlarge the decoded-symbol fallback", () => {
  const f = fixture(), navigation = code(), { x0, y0, x1, y1 } = navigation;
  for (const proof of [{}, { ...navigation.confirmedNavigationInk, x1: 1000 }]) {
    expect(navigationPanelOverlaps(f.layout, [{ ...navigation, confirmedNavigationInk: proof }], dimensions, options))
      .toEqual([{ expected: "7", boxes: [{ x0, y0, x1, y1 }] }]);
  }
});

it("uses actual signed polygons instead of an inflated bounding rectangle on a tilted row", () => {
  const tilted = [{ x: 330, y: 490 }, { x: 510, y: 410 }, { x: 510, y: 420 }, { x: 330, y: 500 }];
  // Its axis-aligned bounds overlap the panel's upper-left corner, but the
  // signed strip itself ends above that corner.
  const layout = { lines: [{ text: "Tilted row", polygon: tilted }] };
  expect(navigationPanelOverlaps(layout, [code()], dimensions, options)).toEqual([]);
  layout.lines[0].polygon = tilted.map(p => ({ x: p.x, y: p.y + 15 }));
  expect(navigationPanelOverlaps(layout, [code()], dimensions, options)).toHaveLength(1);
  layout.lines[0].polygon = polygon(box(420, 480, 20, 12));
  expect(navigationPanelOverlaps(layout, [code()], dimensions, options)).toEqual([]);
});

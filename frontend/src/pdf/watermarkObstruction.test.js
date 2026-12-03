import { describe, expect, it } from "vitest";
import { analyzeWatermarkPage, watermarkRegionCoverage } from "./watermarkPlacement.js";
import { summarizeWatermarkObstruction } from "./watermarkObstruction.js";

function originalPage({ bounds = { x: 0, y: 0, width: 200, height: 160 }, scale = 1, shade = 255 } = {}) {
  const width = Math.round(bounds.width * scale), height = Math.round(bounds.height * scale);
  const data = new Uint8ClampedArray(width * height * 4).fill(shade);
  for (let index = 3; index < data.length; index += 4) data[index] = 255;
  return { data, width, height, bounds, scale };
}

function fill(image, box, shade = 0) {
  const left = Math.round((box.x - image.bounds.x) * image.scale);
  const right = Math.round((box.x + box.width - image.bounds.x) * image.scale);
  const top = Math.round((image.bounds.y + image.bounds.height - box.y - box.height) * image.scale);
  const bottom = Math.round((image.bounds.y + image.bounds.height - box.y) * image.scale);
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const offset = (y * image.width + x) * 4;
    image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = shade;
  }
}

function quadrants({ x, y, width, height }) {
  return [
    { x, y: y + height / 2, width: width / 2, height: height / 2 },
    { x: x + width / 2, y: y + height / 2, width: width / 2, height: height / 2 },
    { x, y, width: width / 2, height: height / 2 },
    { x: x + width / 2, y, width: width / 2, height: height / 2 },
  ];
}

describe("original-page quadrant obstruction summaries", () => {
  it("identifies the obstructed rectangular quadrant without touching source pixels or the retained maps", () => {
    const image = originalPage();
    fill(image, { x: 10, y: 90, width: 60, height: 60 });
    const before = image.data.slice(), boxes = quadrants(image.bounds);
    const map = analyzeWatermarkPage(image), ink = map.ink.slice(), risk = map.risk.slice();
    const summaries = summarizeWatermarkObstruction(map, boxes);
    expect(summaries[0].inkCoverage).toBeCloseTo(3600 / 8000);
    expect(summaries[0].obstructionRisk).toBeGreaterThan(0.4);
    expect(summaries.slice(1)).toEqual(Array(3).fill({ inkCoverage: 0, obstructionRisk: 0 }));
    expect(summarizeWatermarkObstruction(map, boxes)).toEqual(summaries);
    expect(map.ink).toEqual(ink);
    expect(map.risk).toEqual(risk);
    expect(image.data).toEqual(before);
  });

  it("retains dense narrow strokes in ink coverage while distinguishing broad opaque graphics", () => {
    const strokes = originalPage(), graphic = originalPage();
    for (let y = 0; y < 160; y += 4) fill(strokes, { x: 0, y, width: 200, height: 1 });
    fill(graphic, { x: 0, y: 0, width: 50, height: 160 });
    const thin = watermarkRegionCoverage(analyzeWatermarkPage(strokes), strokes.bounds);
    const broad = watermarkRegionCoverage(analyzeWatermarkPage(graphic), graphic.bounds);
    expect(thin.inkCoverage).toBeCloseTo(0.25);
    expect(broad.inkCoverage).toBeCloseTo(thin.inkCoverage);
    expect(thin.obstructionRisk).toBe(0);
    expect(broad.obstructionRisk).toBeGreaterThan(0.22);
  });

  it("counts a gray graphic as risk while treating uniform pale paper as its own background", () => {
    const image = originalPage();
    fill(image, { x: 0, y: 0, width: 50, height: 160 }, 224);
    expect(watermarkRegionCoverage(analyzeWatermarkPage(image), image.bounds))
      .toEqual({ inkCoverage: 0.25, obstructionRisk: 0.25 });
    const pale = originalPage({ shade: 224 });
    expect(watermarkRegionCoverage(analyzeWatermarkPage(pale), pale.bounds))
      .toEqual({ inkCoverage: 0, obstructionRisk: 0 });
  });

  it.each([
    ["portrait", 100, 200], ["landscape", 200, 100],
  ])("queries fractional rectangles correctly on an offset %s crop", (_name, width, height) => {
    const image = originalPage({ bounds: { x: 71.25, y: -37.5, width, height }, scale: 2 });
    fill(image, { ...image.bounds, width: 40 });
    const map = analyzeWatermarkPage(image);
    const box = { x: image.bounds.x + 39.5, y: image.bounds.y + 20.125, width: 1.5, height: 25.25 };
    expect(watermarkRegionCoverage(map, box).inkCoverage).toBeCloseTo(1 / 3, 10);
    expect(watermarkRegionCoverage(map, image.bounds).inkCoverage).toBeCloseTo(40 / width, 10);
  });

  it("weights a partial final analysis cell by its actual queried page area", () => {
    const image = originalPage({ bounds: { x: 17.25, y: -9.5, width: 200.5, height: 99 }, scale: 2 });
    const edge = { x: image.bounds.x + 200, y: image.bounds.y, width: 0.5, height: 99 };
    fill(image, edge);
    const map = analyzeWatermarkPage(image);
    expect(watermarkRegionCoverage(map, edge).inkCoverage).toBeCloseTo(1);
    expect(watermarkRegionCoverage(map, image.bounds).inkCoverage).toBeCloseTo(1 / 401, 10);
  });

  it("bounds uniform maps and keeps the original crop snapshot independent of the raster wrapper", () => {
    for (const [shade, expected] of [[255, 0], [0, 1]]) {
      const image = originalPage({ shade }), bounds = { ...image.bounds };
      const map = analyzeWatermarkPage(image);
      image.bounds.x = 1000;
      expect(watermarkRegionCoverage(map, bounds)).toEqual({ inkCoverage: expected, obstructionRisk: expected });
    }
  });

  it("rejects unknown outside-page area, malformed geometry, and malformed maps", () => {
    const image = originalPage(), map = analyzeWatermarkPage(image);
    for (const box of [null, { ...image.bounds, width: 0 }, { ...image.bounds, x: NaN },
      { ...image.bounds, x: -1 }, { ...image.bounds, y: 1 }, { ...image.bounds, height: Infinity }]) {
      expect(() => watermarkRegionCoverage(map, box)).toThrow(/obstruction query/);
    }
    for (const bad of [null, { ...map, scale: 0 }, { ...map, columns: 0 },
      { ...map, ink: new Float64Array(1) }, { ...map, bounds: { ...map.bounds, width: 0 } }]) {
      expect(() => watermarkRegionCoverage(bad, image.bounds)).toThrow(/obstruction query/);
    }
    const bad = { ...map, risk: map.risk.slice() };
    bad.risk[bad.risk.length - 1] = NaN;
    expect(() => watermarkRegionCoverage(bad, image.bounds)).toThrow(/obstruction map/);
    expect(() => summarizeWatermarkObstruction(map, [])).toThrow("Expected watermark boxes");
    expect(() => summarizeWatermarkObstruction(map, null)).toThrow("Expected watermark boxes");
  });
});

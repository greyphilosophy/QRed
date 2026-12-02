import { expect, it } from "vitest";
import { INK_DISCOVERY_LIMITS, createInkDiscoveryWorkspace, planInkDiscovery, inspectInkTile, finishInkDiscovery } from "./inkDiscovery.js";

function fixture(width = 300, height = 160) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  return { data, width, height };
}
function rectangle(image, x0, y0, width, height, shade) {
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) {
    const p = (y * image.width + x) * 4;
    image.data[p] = image.data[p + 1] = image.data[p + 2] = shade;
  }
}
function line(image, y = 60, shade = 220, x = 30) {
  for (let i = 0; i < 8; i++) rectangle(image, x + i * 11, y, 3, 16, shade);
}
function slice(image, tile) {
  const b = tile.box, width = b.x1 - b.x0, height = b.y1 - b.y0;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) data.set(image.data.subarray(((b.y0 + y) * image.width + b.x0) * 4,
    ((b.y0 + y) * image.width + b.x1) * 4), y * width * 4);
  return { width, height, data };
}
function run(image, words = [], options) {
  const plan = planInkDiscovery(image, words, options);
  return { plan, result: finishInkDiscovery(plan, plan.tiles.map(tile => inspectInkTile(slice(image, tile), tile, plan))) };
}

it("locates faint glyph-like ink without text or signed hints, leaving original pixels unchanged", () => {
  const image = fixture(); line(image);
  const before = image.data.slice(), { plan, result } = run(image, [{ text: "never transfer this", confidence: 90,
    bbox: { x0: 10, y0: 10, x1: 35, y1: 30 } }]);
  expect(result.complete).toBe(true);
  expect(result.regions).toHaveLength(1);
  expect(result.regions[0]).toMatchObject({ bbox: { x0: 18, y0: 48, x1: 122, y1: 88 }, glyphs: 8, ink: 384 });
  expect(JSON.stringify(plan)).not.toContain("never transfer");
  expect(image.data).toEqual(before);
});

it("uses local stroke structure, retaining dark glyphs and rejecting broad solid gray modules", () => {
  const image = fixture(); line(image, 45, 0);
  for (let i = 0; i < 7; i++) rectangle(image, 20 + i * 32, 110, 22, 22, 220);
  const { result } = run(image);
  expect(result.complete).toBe(true);
  expect(result.regions).toHaveLength(1);
  expect(result.regions[0].bbox.y1).toBeLessThan(100);
});

it("does not interpret transparent black pixels as visible ink", () => {
  const image = fixture(); line(image, 60, 0);
  for (let p = 0; p < image.data.length; p += 4) if (image.data[p] === 0) image.data[p + 3] = 0;
  expect(run(image).result.regions).toEqual([]);
});

it("excludes observed word boxes and refuses crops that would cut through an observed neighbor", () => {
  const image = fixture(); line(image);
  const observed = [{ bbox: { x0: 30, y0: 60, x1: 110, y1: 76 }, confidence: 80 }];
  expect(run(image, observed).result.regions).toEqual([]);
  const neighbor = [{ bbox: { x0: 20, y0: 61, x1: 22, y1: 75 }, confidence: 80 }];
  expect(run(image, neighbor).result.regions).toEqual([]);
});

it("keeps the candidate cap explicit instead of claiming all located ink was shown", () => {
  const image = fixture(300, 300);
  line(image, 40); line(image, 130); line(image, 220);
  const { result } = run(image);
  expect(result.regions).toHaveLength(2);
  expect(result.candidateCount).toBe(3);
  expect(result.complete).toBe(false);
  expect(result.reason).toBe("candidate-limit");
  expect(result.coverage.scannedPixels).toBe(90000);
});

it("makes a full-resolution bounded plan that includes halo work in its pixel cap", () => {
  const plan = planInkDiscovery({ width: 1344, height: 1704 }, []);
  expect(plan.tiles).toHaveLength(2);
  expect(plan.reason).toBeUndefined();
  expect(plan.tiles.reduce((n, tile) => n + tile.pixels, 0)).toBeLessThanOrEqual(2_500_000);
  expect(plan.tiles.reduce((n, tile) => n + (tile.core.x1 - tile.core.x0) * (tile.core.y1 - tile.core.y0), 0)).toBe(1344 * 1704);
  for (const tile of plan.tiles) expect(tile.pixels).toBeLessThanOrEqual(INK_DISCOVERY_LIMITS.maxTilePixels);
  const partial = planInkDiscovery({ width: 4032, height: 3024 }, []);
  expect(partial.reason).toBe("pixel-limit");
  expect(finishInkDiscovery(partial).complete).toBe(false);
});

it("uses the remaining shared pixel budget for a smaller final band without losing its halo", () => {
  const full = planInkDiscovery({ width: 1344, height: 1704 }, []);
  const partial = planInkDiscovery({ width: 1344, height: 1704 }, [], { maxPixels: 2_200_000 });
  expect(partial.tiles).toHaveLength(2);
  expect(partial.reason).toBe("pixel-limit");
  expect(partial.tiles[1].core.y0).toBe(full.tiles[1].core.y0);
  expect(partial.tiles[1].core.y1).toBeLessThan(full.tiles[1].core.y1);
  expect(partial.tiles[1].box.y1 - partial.tiles[1].core.y1).toBe(partial.halo);
  const used = partial.tiles.reduce((n, tile) => n + tile.pixels, 0);
  expect(used).toBeLessThanOrEqual(2_200_000);
  expect(2_200_000 - used).toBeLessThan(1344);
});

it("preserves a line crossing a core boundary and ignores observations outside the tile", () => {
  const image = fixture(1344, 1704), preliminary = planInkDiscovery(image, []);
  const boundary = preliminary.tiles[0].core.y1;
  line(image, boundary - 6, 220, 40);
  const words = [{ bbox: { x0: 1200, y0: 10, x1: 1280, y1: 30 }, confidence: 80 }];
  const { result } = run(image, words);
  expect(result.complete).toBe(true);
  expect(result.regions).toHaveLength(1);
  expect(result.regions[0].bbox.y0).toBe(boundary - 18);
  expect(result.coverage.scannedPixels).toBe(image.width * image.height);
});

it("observations entirely left of a later tile do not erase that tile's residual mask", () => {
  const image = fixture(1900, 180); line(image, 60, 220, 1600);
  const words = [{ bbox: { x0: 30, y0: 60, x1: 90, y1: 76 }, confidence: 80 }];
  const { result } = run(image, words);
  expect(result.regions).toHaveLength(1);
  expect(result.regions[0].bbox.x0).toBe(1588);
});

it("returns an explicit incomplete result when the deadline expires during a tile", () => {
  const image = fixture(), plan = planInkDiscovery(image), tile = plan.tiles[0];
  let clock = 0;
  const row = inspectInkTile(image, tile, plan, { now: () => clock++, deadline: 4 });
  const result = finishInkDiscovery(plan, [row]);
  expect(result.complete).toBe(false);
  expect(result.reason).toBe("deadline");
  expect(result.coverage.scannedPixels).toBe(0);
  expect(result.coverage.processedPixels).toBe(image.width * image.height);
});

it("checks the cooperative deadline while masking many overlapping observed boxes", () => {
  const image = fixture(100, 100);
  const observations = Array.from({ length: 8192 }, () => ({ bbox: { x0: 0, y0: 0, x1: 100, y1: 100 }, confidence: 80 }));
  const plan = planInkDiscovery(image, observations);
  let ticks = 0;
  const result = inspectInkTile(image, plan.tiles[0], plan, { now: () => ++ticks, deadline: 100 });
  expect(result).toMatchObject({ complete: false, reason: "deadline", scannedPixels: 0 });
  expect(result.diagnostics.components).toBe(0);
});

it("reuses bounded scratch for successive tiles without retaining an earlier tile's ink", () => {
  const image = fixture(), plan = planInkDiscovery(image), tile = plan.tiles[0];
  const workspace = createInkDiscoveryWorkspace(image.width * image.height, image.width);
  const buffers = Object.values(workspace).map(array => array.buffer);
  line(image, 50);
  expect(inspectInkTile(image, tile, plan, { workspace }).regions).toHaveLength(1);
  image.data.fill(255);
  expect(inspectInkTile(image, tile, plan, { workspace }).regions).toEqual([]);
  expect(Object.values(workspace).map(array => array.buffer)).toEqual(buffers);
  expect(() => createInkDiscoveryWorkspace(INK_DISCOVERY_LIMITS.maxTilePixels + 1, 100)).toThrow(RangeError);
});

it("does not claim coverage for invalid input, invalid observations, or an insufficient pixel allowance", () => {
  expect(finishInkDiscovery(planInkDiscovery({ width: Infinity, height: 10 })).reason).toBe("invalid-image");
  expect(finishInkDiscovery(planInkDiscovery({ width: 10000, height: 10000 })).reason).toBe("invalid-image");
  expect(finishInkDiscovery(planInkDiscovery({ width: 300, height: 160 }, [], { maxPixels: 100 })).reason).toBe("pixel-limit");
  const image = fixture(); line(image);
  const result = run(image, [{ bbox: { x0: 1, y0: 2, x1: NaN, y1: 12 }, confidence: 90 }]).result;
  expect(result.complete).toBe(false);
  expect(result.reason).toBe("invalid-observation");
  expect(result.regions).toHaveLength(1);
});

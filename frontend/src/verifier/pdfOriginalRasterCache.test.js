import { describe, expect, it } from "vitest";
import { createPdfOriginalRasterCache } from "./pdfOriginalRasterCache.js";

describe("ephemeral PDF raster reuse", () => {
  const frame = size => ({ data: new Uint8ClampedArray(size), width: 1, height: size / 4 });

  it("holds at most two bounded originals and reuses the identical pixels", () => {
    const cache = createPdfOriginalRasterCache({ maxBytes: 100, maxPages: 2 });
    const a = frame(40), b = frame(40), c = frame(40);
    expect(cache.remember(1, a)).toBe(true);
    expect(cache.remember(2, b)).toBe(true);
    expect(cache.get(1)).toEqual(a);
    expect(cache.get(1)).not.toBe(a);
    expect(cache.get(1).data).not.toBe(a.data);
    expect(cache.remember(3, c)).toBe(true);
    expect(cache.get(1)).toBeUndefined();
    expect(cache.get(2)).toEqual(b);
    expect(cache.get(3)).toEqual(c);
    expect(cache.pages).toBe(2);
    expect(cache.bytes).toBe(80);
  });

  // Always hand callbacks a fresh pixel buffer: they may draw on it or
  // transfer it to a worker. The retained raster itself remains untouched.
  it("hands callbacks disposable pixel buffers and bounds without corrupting the retained original", () => {
    const cache = createPdfOriginalRasterCache();
    const original = { ...frame(40), bounds: { x: 1, y: 2, width: 1, height: 10 } };
    original.data[0] = 77;
    expect(cache.remember(1, original)).toBe(true);
    const first = cache.get(1);
    first.bounds.x = 99;
    first.data[0] = 33;
    const transferred = structuredClone(first.data, { transfer: [first.data.buffer] });
    expect(first.data.byteLength).toBe(0);
    expect(transferred[0]).toBe(33);
    expect(cache.get(1)).toEqual(original);
    expect(cache.get(1).data[0]).toBe(77);
    expect(cache.get(1).bounds.x).toBe(1);
    expect(cache.bytes).toBe(40);
  });

  it("does not cache oversized, invalid or evicted page rasters", () => {
    const cache = createPdfOriginalRasterCache({ maxBytes: 80, maxPages: 2 });
    const a = frame(56), large = frame(100), b = frame(48);
    a.data[0] = 77;
    expect(cache.remember(1, a)).toBe(true);
    expect(cache.remember(2, large)).toBe(false);
    expect(cache.get(1).data[0]).toBe(77);
    const copy = cache.get(1);
    copy.data[0] = 1;
    expect(cache.get(1).data[0]).toBe(77);
    expect(cache.remember(2, b)).toBe(true);
    expect(cache.get(1)).toBeUndefined();
    expect(cache.bytes).toBe(48);
    expect(cache.remember(-1, b)).toBe(false);
    expect(cache.remember(4, { data: new Uint8Array() })).toBe(false);
    expect(() => createPdfOriginalRasterCache({ maxBytes: 0 })).toThrow();
  });
});

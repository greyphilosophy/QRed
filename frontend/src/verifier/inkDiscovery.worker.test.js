import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { planInkDiscovery } from "./inkDiscovery.js";

let surface;
beforeEach(async () => {
  vi.resetModules();
  surface = { postMessage: vi.fn() };
  vi.stubGlobal("self", surface);
  await import("./inkDiscovery.worker.js");
});
afterEach(() => vi.unstubAllGlobals());

it("processes the transferred tile, reports bounded coverage, and releases its pixels", () => {
  const image = { width: 160, height: 80, data: new Uint8ClampedArray(160 * 80 * 4).fill(255) };
  const plan = planInkDiscovery(image, []);
  surface.onmessage({ data: { type: "start", plan, scratch: { pixels: 12800, dimension: 160 } } });
  expect(surface.postMessage).toHaveBeenLastCalledWith({ type: "ready" });
  surface.onmessage({ data: { type: "tile", image, tile: plan.tiles[0], remainingMs: 1000 } });
  expect(surface.postMessage).toHaveBeenLastCalledWith({ type: "tile", result: expect.objectContaining({
    complete: true, regions: [], scannedPixels: 12800, processedPixels: 12800,
  }) });
  expect(image.data.every(value => value === 0)).toBe(true);
});

it("returns only a generic error for an invalid request, without echoing private data", () => {
  surface.onmessage({ data: { type: "private text", secret: "page text" } });
  expect(surface.postMessage).toHaveBeenCalledWith({ type: "error" });
});

it("returns incomplete coverage when its cooperative deadline has already expired", () => {
  const image = { width: 160, height: 80, data: new Uint8ClampedArray(160 * 80 * 4).fill(255) };
  const plan = planInkDiscovery(image, []);
  surface.onmessage({ data: { type: "start", plan, scratch: { pixels: 12800, dimension: 160 } } });
  surface.onmessage({ data: { type: "tile", image, tile: plan.tiles[0], remainingMs: 0 } });
  expect(surface.postMessage).toHaveBeenLastCalledWith({ type: "tile", result: expect.objectContaining({
    complete: false, reason: "deadline", scannedPixels: 0,
  }) });
});

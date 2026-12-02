import { expect, it, vi } from "vitest";
import { scanWatermarkRegions } from "./watermarkRegionScan.js";

it.each([null, (u, v) => ({ x: u * 180, y: v * 240 })])(
  "rejects another photo's preparation before reading pixels or emitting a seal (mapping: %s)", pageMapping => {
    const image = { get width() { throw new Error("Read pixels from the wrong photo"); } };
    const preparation = { source: {}, paper: vi.fn() }, onSeal = vi.fn();
    expect(() => scanWatermarkRegions(image, { preparation, pageMapping, onSeal,
      regions: [{ x: 0, y: 0, width: 10, height: 10 }] })).toThrow("another image");
    expect(preparation.paper).not.toHaveBeenCalled();
    expect(onSeal).not.toHaveBeenCalled();
  });

it("reuses completed empty region discovery while retaining the page-geometry fallback", () => {
  const image = { get width() { throw new Error("Repeated completed region discovery"); } };
  const preparation = { source: image, paper: vi.fn(() => ({ status: "unavailable", reason: "no-page" })) };
  expect(scanWatermarkRegions(image, { preparation, regions: [] })).toEqual([]);
  expect(preparation.paper).toHaveBeenCalledOnce();
});

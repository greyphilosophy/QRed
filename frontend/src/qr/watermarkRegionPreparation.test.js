import { expect, it, vi } from "vitest";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import * as rectified from "./rectifiedSealScan.js";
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

function blankPage() {
  const image = { width: 200, height: 260, data: new Uint8ClampedArray(200 * 260 * 4).fill(255) };
  const pageMapping = (u, v) => ({ x: 199 * u, y: 259 * v });
  return { image, options: { regions: [], pageMapping, preparation: createPhotoScanPreparation(image) } };
}

// Each quadrant has its own finders, version, alignment marks and local bend.
// Skipping a profile or shrinking around an edge can leave a part unreadable.
// A blank page forces the whole-page reader through every fallback without a hit.
it("tries each quadrant independently at full and centered 97% scale for all three insets", () => {
  const { image, options } = blankPage();
  const reader = vi.spyOn(rectified, "createRectifiedSealScanner");
  try {
    expect(scanWatermarkRegions(image, options)).toEqual([]);
    const boxes = reader.mock.calls.map(([source, { pageMapping, regions }], index) => {
      expect(source).toBe(image);
      expect(regions).toHaveLength(1);
      expect(reader.mock.results[index].value.assessment().reason).toBe("no-grid");
      const [{ x, y, width, height }] = regions;
      return [pageMapping(x, y), pageMapping(x + width, y + height)];
    });

    const point = (u, v) => ({ x: expect.closeTo(199 * u, 5), y: expect.closeTo(259 * v, 5) });
    for (const [mx, my] of [[54 / 612, 54 / 792], [36 / 612, 36 / 792], [.03, .03]]) {
      for (const scale of [1, .97]) {
        const dx = (.5 - mx) * scale, dy = (.5 - my) * scale;
        for (const x of [.5 - dx, .5]) for (const y of [.5 - dy, .5]) {
          expect(boxes).toContainEqual([point(x, y), point(x + dx, y + dy)]);
        }
      }
    }
  } finally {
    reader.mockRestore();
  }
}, 15_000);

// The caller checkpoints each recovered part and bounds the entire pass.
// Once the deadline expires, even constructing the next reader wastes work.
it("stops constructing quadrant readers when the shared budget expires", () => {
  const { image, options } = blankPage();
  const reader = vi.spyOn(rectified, "createRectifiedSealScanner");
  try {
    const shouldContinue = () => reader.mock.calls.length < 4;
    expect(scanWatermarkRegions(image, { ...options, shouldContinue })).toEqual([]);
    expect(reader).toHaveBeenCalledTimes(4);
    expect(reader.mock.results.at(-1).value.assessment().status).toBe("interrupted");
  } finally {
    reader.mockRestore();
  }
}, 15_000);

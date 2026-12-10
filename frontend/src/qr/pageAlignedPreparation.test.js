import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import jsQR from "jsqr";
import { createPageAlignedScanner } from "./pageAlignedScan.js";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import { readErasedQrMatrix } from "./qrErasureRecovery.js";
import { recoverRefinedQrRegion } from "./pageAlignedRecovery.js";
import { framedBanner, renderBanner } from "./testSupport/blackBannerFixture.js";

vi.mock("jsqr", () => ({ default: vi.fn(() => null) }));
vi.mock("./qrErasureRecovery.js", () => ({ readErasedQrMatrix: vi.fn(() => null) }));
vi.mock("./pageAlignedRecovery.js", () => ({ recoverRefinedQrRegion: vi.fn(() => null) }));

let page;
beforeAll(async () => { page = await renderBanner("normal"); });
beforeEach(() => {
  jsQR.mockClear(); readErasedQrMatrix.mockClear(); recoverRefinedQrRegion.mockClear();
});

function countReads(source) {
  let reads = 0;
  const data = new Proxy(source.data, {
    get(target, property) {
      if (typeof property === "string" && /^\d+$/.test(property)) reads++;
      return Reflect.get(target, property, target);
    },
  });
  return { image: { ...source, data }, reads: () => reads };
}

it("reuses completed full-page evidence and prepares quadrants only when requested", () => {
  const tracked = countReads(page), scanner = createPageAlignedScanner(tracked.image);
  const assessment = scanner.inspect();
  expect(assessment.status).toBe("ready");
  expect(assessment.candidateCount).toBeGreaterThan(0);
  expect(assessment.bestVersion).toBeGreaterThan(0);
  expect(jsQR).not.toHaveBeenCalled();
  expect(readErasedQrMatrix).not.toHaveBeenCalled();
  const fullPageReads = tracked.reads();
  expect(fullPageReads).toBeGreaterThan(0);
  expect(scanner.inspect()).toEqual(assessment);
  expect(scanner.scan({ fullPageOnly: true, maxAttempts: 0 })).toEqual([]);
  expect(tracked.reads()).toBe(fullPageReads);

  expect(scanner.scan({ maxAttempts: 0 })).toEqual([]);
  const quadrantReads = tracked.reads();
  expect(quadrantReads).toBeGreaterThan(fullPageReads);

  // Rebuilding the paper brightness map when adding quadrants would
  // sample the same pixels twice. Compare against preparing both layouts
  // together so this stays independent of the number of probes per tile.
  const direct = countReads(page);
  expect(createPageAlignedScanner(direct.image).scan({ maxAttempts: 0 })).toEqual([]);
  expect(quadrantReads).toBeLessThanOrEqual(direct.reads());

  expect(scanner.scan({ maxAttempts: 0 })).toEqual([]);
  expect(tracked.reads()).toBe(quadrantReads);
  expect(jsQR).not.toHaveBeenCalled();
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();
}, 20000);

// One score calculation is cancellable. Only its completed list may be
// reused; an interrupted chooseVersions result can be a truncated list.
// Preparation belongs to one frozen image. Complete paper measurements and
// public-pattern scores survive an early allowance; unfinished rankings do
// not become a cached claim that a layout is absent.
it("resumes an interrupted ranking without caching truncated version lists", () => {
  const scanner = createPageAlignedScanner(page);
  let checks = 0;
  expect(scanner.inspect({ shouldContinue: () => ++checks < 65 }).status).toBe("interrupted");
  const resumed = scanner.inspect();
  expect(resumed).toEqual(createPageAlignedScanner(page).inspect());
  expect(resumed.status).toBe("ready");
  expect(resumed.candidateCount).toBeGreaterThan(0);
  expect(jsQR).not.toHaveBeenCalled();
});

// Zero full-page candidates is uncertainty, not evidence against a
// compact watermark, a four-piece page or later local refinement.
it("keeps a zero-candidate full-page assessment uncertain for later quadrant refinement", () => {
  const image = framedBanner({ width: 180, height: 240,
    data: new Uint8ClampedArray(180 * 240 * 4).fill(255) });
  const scanner = createPageAlignedScanner(image);
  expect(scanner.inspect()).toEqual({ status: "ready", candidateCount: 0, bestScore: 0, bestVersion: null });
  expect(scanner.scan({ deep: true, maxAttempts: 0 })).toEqual([]);
  expect(recoverRefinedQrRegion).toHaveBeenCalled();
});

it("rejects preparation from another photo and does no work for an expired new request", () => {
  const preparation = createPhotoScanPreparation(page);
  expect(() => createPageAlignedScanner({ ...page }, { preparation })).toThrow("another image");
  const image = { get width() { throw new Error("Cancelled image was read"); } };
  const scanner = createPageAlignedScanner(image);
  expect(scanner.inspect({ shouldContinue: () => false }).status).toBe("interrupted");
  expect(scanner.scan({ shouldContinue: () => false })).toEqual([]);
});

// Reject oversized rasters before touching pixels. A sparse gray source
// lets calibration start at the limit without allocating a 320 MB fixture.
it.each([[8000, 6000, true], [10000, 8000, true], [10001, 8000, false]])("bounds photo preparation at %i × %i", (width, height, allowed) => {
  let read = false;
  const data = new Proxy({ length: width * height * 4 }, {
    get(target, property) {
      if (typeof property !== "string" || !/^\d+$/.test(property)) return Reflect.get(target, property);
      read = true;
      return 220;
    },
  });
  const source = { width, height, data };
  const shouldContinue = () => !read;
  for (const inspect of [
    () => createPageAlignedScanner(source).inspect({ shouldContinue }),
    () => createPhotoScanPreparation(source).paper(shouldContinue),
  ]) {
    read = false;
    const result = inspect();
    if (!allowed) {
      expect(result).toMatchObject({ status: "unavailable", reason: "invalid-image" });
      expect(read).toBe(false);
    } else {
      expect(read).toBe(true);
      expect(result.status).toBe("interrupted");
    }
  }
});

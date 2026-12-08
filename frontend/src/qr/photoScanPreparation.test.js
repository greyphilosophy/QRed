import { beforeEach, expect, it, vi } from "vitest";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import { locatePaper, pageHomography } from "./pageAlignedScan.js";
import { curvedPaperMapping } from "./curvedPaper.js";
import { estimatePaperColor } from "./paperColor.js";

vi.mock("./pageAlignedScan.js", () => ({ locatePaper: vi.fn(), pageHomography: vi.fn() }));
vi.mock("./curvedPaper.js", () => ({ curvedPaperMapping: vi.fn() }));
vi.mock("./paperColor.js", () => ({ estimatePaperColor: vi.fn() }));

const source = { width: 180, height: 240, data: new Uint8ClampedArray(180 * 240 * 4) };
const quad = [{ x: 10, y: 10 }, { x: 170, y: 10 }, { x: 170, y: 230 }, { x: 10, y: 230 }];
const mapping = (u, v) => ({ x: 10 + 160 * u, y: 10 + 220 * v });
beforeEach(() => {
  locatePaper.mockReset().mockReturnValue(quad);
  pageHomography.mockReset().mockReturnValue(mapping);
  curvedPaperMapping.mockReset().mockReturnValue(null);
  estimatePaperColor.mockReset().mockReturnValue([1.1, 1, .9]);
});

// Keep measured geometry inside one frozen-photo request. Readers receive
// this object explicitly; camera frames and later photographs cannot inherit
// a previous page outline or a budget-limited negative result.
it("shares completed calibration and paper geometry only within one photo request", () => {
  const preparation = createPhotoScanPreparation(source);
  expect(locatePaper).not.toHaveBeenCalled();
  const first = preparation.paper();
  expect(first).toMatchObject({ status: "ready", quad, mapping });
  expect(first.image).toMatchObject({ width: 180, height: 240, paperColor: [1.1, 1, .9] });
  expect(first.image.data).toBe(source.data);
  expect(preparation.paper()).toBe(first);
  expect(locatePaper).toHaveBeenCalledOnce();
  expect(estimatePaperColor).toHaveBeenCalledOnce();
  expect(source.paperColor).toBeUndefined();
  createPhotoScanPreparation(source).paper();
  expect(locatePaper).toHaveBeenCalledTimes(2);
});

// locatePaper currently completes synchronously once started. Its
// completed negative is reusable even if that work used the allowance.
it("retains a completed no-page observation without treating cancellation as absence", () => {
  locatePaper.mockReturnValue(null);
  const preparation = createPhotoScanPreparation(source);
  expect(preparation.paper(() => false)).toMatchObject({ status: "interrupted" });
  expect(locatePaper).not.toHaveBeenCalled();
  let running = true;
  locatePaper.mockImplementation(() => { running = false; return null; });
  const completed = preparation.paper(() => running);
  expect(running).toBe(false);
  expect(completed).toMatchObject({ status: "unavailable", reason: "no-page" });
  expect(preparation.paper(() => false)).toMatchObject({ status: "interrupted" });
  expect(preparation.paper()).toBe(completed);
  expect(locatePaper).toHaveBeenCalledOnce();
});

it("retains completed color calibration when the first allowance ends before paper finding", () => {
  const preparation = createPhotoScanPreparation(source);
  let checks = 0;
  expect(preparation.paper(() => ++checks === 1)).toMatchObject({ status: "interrupted" });
  expect(locatePaper).not.toHaveBeenCalled();
  expect(preparation.paper()).toMatchObject({ status: "ready" });
  expect(estimatePaperColor).toHaveBeenCalledOnce();
});

it("retries an interrupted curved outline and caches a completed negative", () => {
  const preparation = createPhotoScanPreparation(source);
  let running = true;
  curvedPaperMapping.mockImplementationOnce((_source, shouldContinue) => {
    expect(shouldContinue()).toBe(true);
    running = false;
    expect(shouldContinue()).toBe(false);
    running = true;
    expect(shouldContinue()).toBe(false);
    return null;
  });
  expect(preparation.curved(() => running)).toMatchObject({ status: "interrupted" });
  expect(preparation.curved()).toMatchObject({ status: "unavailable", reason: "no-curve" });
  expect(preparation.curved()).toMatchObject({ status: "unavailable", reason: "no-curve" });
  expect(curvedPaperMapping).toHaveBeenCalledTimes(2);
  expect(curvedPaperMapping.mock.calls[0][0]).toBe(source);
});

// Native ImageData dimensions are prototype getters. Preserve the
// source pixels and PDF crop fields while materializing those getters.
it("preserves inherited dimensions and the known PDF crop without recalibrating it", () => {
  const imageData = Object.assign(Object.create({ get width() { return 180; }, get height() { return 240; } }),
    { data: source.data, bounds: { width: 612, height: 792 }, scale: 2 });
  const found = createPhotoScanPreparation(imageData).paper();
  expect(found.image).toMatchObject({ width: 180, height: 240, bounds: imageData.bounds, scale: 2 });
  expect(found.image.data).toBe(source.data);
  expect(estimatePaperColor).not.toHaveBeenCalled();
});

it("does no image work when construction or the first request is cancelled", () => {
  const source = { get width() { throw new Error("Cancelled source was read"); } };
  const preparation = createPhotoScanPreparation(source);
  expect(preparation.paper(() => false).status).toBe("interrupted");
  expect(preparation.curved(() => false).status).toBe("interrupted");
  expect(locatePaper).not.toHaveBeenCalled();
  expect(curvedPaperMapping).not.toHaveBeenCalled();
});

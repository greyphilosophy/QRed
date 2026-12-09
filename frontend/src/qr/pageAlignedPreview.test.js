import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import jsQR from "jsqr";
import { scanPageAlignedImage, scanPageAlignedPreview } from "./pageAlignedScan.js";
import { readErasedQrMatrix } from "./qrErasureRecovery.js";
import { recoverRefinedQrRegion } from "./pageAlignedRecovery.js";
import { framedBanner, renderBanner } from "./testSupport/blackBannerFixture.js";

vi.mock("jsqr", () => ({ default: vi.fn(() => null) }));
vi.mock("./qrErasureRecovery.js", () => ({ readErasedQrMatrix: vi.fn(() => null) }));
vi.mock("./pageAlignedRecovery.js", () => ({ recoverRefinedQrRegion: vi.fn(() => null) }));

let photo;
beforeAll(async () => { photo = framedBanner(await renderBanner("normal")); });
beforeEach(() => {
  jsQR.mockReset().mockReturnValue(null);
  readErasedQrMatrix.mockReset().mockReturnValue(null);
  recoverRefinedQrRegion.mockReset().mockReturnValue(null);
});

// Try the predictable full-page grid before expensive local alignment. The
// two matrix attempts belong to the entire preview, not each format,
// rotation or print-scale hypothesis. A miss is not a final scan result.
it("shares two preview attempts across the ranked page and version hypotheses", () => {
  // Keep real paper finding and public-pattern scoring. Make decoding miss
  // so the probe must enforce its cap even though more candidates exist.
  expect(scanPageAlignedPreview(photo)).toEqual([]);
  expect(jsQR).toHaveBeenCalledTimes(2);
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();

  jsQR.mockClear();
  expect(scanPageAlignedImage(photo, { fullPageOnly: true, maxAttempts: 3 })).toEqual([]);
  expect(jsQR).toHaveBeenCalledTimes(3);
});

it("stops before erasure recovery or another candidate when the caller cancels", () => {
  let cancelled = false;
  const shouldContinue = () => !cancelled;
  jsQR.mockImplementationOnce((_pixels, _width, _height, options) => {
    expect(options.shouldContinue).toBe(shouldContinue);
    cancelled = true;
    return null;
  });
  expect(scanPageAlignedPreview(photo, { shouldContinue })).toEqual([]);
  expect(jsQR).toHaveBeenCalledTimes(1);
  expect(readErasedQrMatrix).not.toHaveBeenCalled();
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();
});

it("honors an already-cancelled preview before reading the photograph", () => {
  const image = { get width() { throw new Error("Cancelled image was read"); } };
  expect(scanPageAlignedPreview(image, { shouldContinue: () => false })).toEqual([]);
  expect(jsQR).not.toHaveBeenCalled();
  expect(readErasedQrMatrix).not.toHaveBeenCalled();
});

// A preview miss must leave the same pixels eligible for deeper recovery.
it("still attempts deep refinement on the same photograph after a preview miss", () => {
  expect(scanPageAlignedPreview(photo)).toEqual([]);
  expect(jsQR).toHaveBeenCalledTimes(2);
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();

  jsQR.mockClear();
  expect(scanPageAlignedImage(photo, { deep: true, maxAttempts: 0 })).toEqual([]);
  expect(jsQR).not.toHaveBeenCalled();
  expect(recoverRefinedQrRegion).toHaveBeenCalled();
}, 30000);

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import jsQR from "jsqr";
import { createQRedQrSymbol } from "../qredQr.js";
import { qrPayloadBytes } from "../sealFormat.js";
import { repackPageSeals } from "../sealRepacking.js";
import { createPageAlignedScanner, locatePaper, pageWatermarkRegions, scanPageAlignedImage, scanPageAlignedPreview } from "./pageAlignedScan.js";
import { qredPayloadFromScanResult } from "./qrPayload.js";
import { readErasedQrMatrix } from "./qrErasureRecovery.js";
import { recoverRefinedQrRegion } from "./pageAlignedRecovery.js";
import { pageHomography } from "./paperGeometry.js";

vi.mock("jsqr", async importOriginal => {
  const actual = await importOriginal();
  return { default: vi.fn(actual.default) };
});
vi.mock("./paperGeometry.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, pageHomography: vi.fn(actual.pageHomography) };
});
vi.mock("./watermarkLayout.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, pageWatermarkRegions: vi.fn(actual.pageWatermarkRegions) };
});
vi.mock("./qrErasureRecovery.js", () => ({ readErasedQrMatrix: vi.fn(() => null) }));
vi.mock("./pageAlignedRecovery.js", () => ({ recoverRefinedQrRegion: vi.fn(() => null) }));

const actualJsQR = (await vi.importActual("jsqr")).default;
const actualPageWatermarkRegions = (await vi.importActual("./watermarkLayout.js")).pageWatermarkRegions;
const digest = data => createHash("sha256").update(data).digest("hex");
const corners = [{ x: 60, y: 60 }, { x: 1283, y: 60 },
  { x: 1283, y: 1643 }, { x: 60, y: 1643 }];

function observeFirstPixel(pixels, onRead) {
  // Inherit every other channel directly from the real raster. A Proxy would
  // intercept millions of unrelated reads. Freeze the view so writes cannot
  // shadow the pixels checked by the digest.
  return Object.freeze(Object.create(pixels, {
    length: { value: pixels.length },
    0: { get() { onRead(); return pixels[0]; } },
  }));
}

function blankPhoto() {
  const width = 1344, height = 1704;
  const data = new Uint8ClampedArray(width * height * 4).fill(51);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (let y = 60; y <= 1643; y++) {
    data.fill(255, (y * width + 60) * 4, (y * width + 1284) * 4);
  }
  return { width, height, data };
}

function fourCodePhoto(seals) {
  const photo = blankPhoto();
  const regions = pageWatermarkRegions(4);
  for (let i = 0; i < seals.length; i++) {
    const { modules } = createQRedQrSymbol(seals[i], { errorCorrectionLevel: "H" });
    const region = regions[i];
    const left = 60 + 1223 * region.x, top = 60 + 1583 * region.y;
    const width = 1223 * region.width, height = 1583 * region.height;
    for (let y = Math.ceil(top); y < top + height; y++) {
      for (let x = Math.ceil(left); x < left + width; x++) {
        const row = Math.floor((y - top) / height * modules.size);
        const col = Math.floor((x - left) / width * modules.size);
        if (!modules.get(row, col)) continue;
        const offset = (y * photo.width + x) * 4;
        photo.data[offset] = photo.data[offset + 1] = photo.data[offset + 2] = 230;
      }
    }
  }
  return photo;
}

let seals, fourCodes;
beforeAll(async () => {
  const reference = JSON.parse(readFileSync(new URL(
    "../../../tests/fixtures/adaptive-watermark/expected.json", import.meta.url), "utf8"));
  seals = await repackPageSeals(reference.seals);
  fourCodes = fourCodePhoto(seals);
});
beforeEach(() => {
  jsQR.mockReset().mockImplementation(actualJsQR);
  pageHomography.mockClear();
  pageWatermarkRegions.mockReset().mockImplementation(actualPageWatermarkRegions);
  readErasedQrMatrix.mockReset().mockReturnValue(null);
  recoverRefinedQrRegion.mockReset().mockReturnValue(null);
});

it("measures native paper edges without retaining the preview's subpixel inset or altering the photo", () => {
  const image = blankPhoto(), before = digest(image.data);
  const coarse = locatePaper(image);
  expect(coarse).toHaveLength(4);
  expect(Math.hypot(coarse[0].x - corners[0].x, coarse[0].y - corners[0].y)).toBeGreaterThan(.5);
  expect(locatePaper(image, { nativeResolution: true })).toEqual(corners);
  expect(digest(image.data)).toBe(before);
});

it.each([20, 320])("cancels a native measurement after %i edge checks and can retry the same pixels", stopAfter => {
  const image = blankPhoto(), before = digest(image.data);
  let checks = 0;
  expect(locatePaper(image, { nativeResolution: true,
    shouldContinue: () => ++checks < stopAfter })).toBeNull();
  expect(checks).toBe(stopAfter);
  expect(locatePaper(image, { nativeResolution: true })).toEqual(corners);
  expect(digest(image.data)).toBe(before);
});

it("does not read an already-cancelled native photograph", () => {
  const image = { get width() { throw new Error("Cancelled image was read"); } };
  expect(locatePaper(image, { nativeResolution: true, shouldContinue: () => false })).toBeNull();
});

it("retains three distinct results when two measured quadrants decode the same payload", () => {
  // Geometry, QR scoring and optical decoding stay real. Simulate the decoder
  // returning an already-seen valid payload for one quadrant: three distinct
  // seals do not imply that a fourth region was absent.
  let replaced = 0;
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    if (qredPayloadFromScanResult(found) !== seals[0]) return found;
    replaced++;
    return { ...found, binaryData: [...qrPayloadBytes(seals[1])] };
  });
  const result = createPageAlignedScanner(fourCodes).scan({ deep: true, maxAttempts: 20 });
  expect(replaced).toBeGreaterThan(0);
  expect(new Set(result.map(found => found.seal))).toEqual(new Set(seals.slice(1)));
  expect(jsQR.mock.calls.length).toBeLessThanOrEqual(20);
}, 15000);

it("keeps the missing-quadrant retry within the shared matrix allowance", () => {
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    return qredPayloadFromScanResult(found) === seals[0] ? null : found;
  });
  const before = digest(fourCodes.data);
  const result = createPageAlignedScanner(fourCodes).scan({ deep: true, maxAttempts: 12 });
  expect(new Set(result.map(found => found.seal))).toEqual(new Set(seals.slice(1)));
  expect(jsQR.mock.calls.length).toBeLessThanOrEqual(12);
  expect(digest(fourCodes.data)).toBe(before);
}, 15000);

// Preview edges can sit a fraction of a native pixel inward. Recover the
// missing region from the same original photo using the native paper edges.
// Establish positive native-only recovery alongside the permanent-miss and
// cancellation controls. Decoder suppression models a coarse sampling miss,
// not physical optical degradation. The location must use native paper edges,
// not merely a later successful coarse hypothesis.
it("checkpoints a fourth distinct payload recovered on the native paper grid", () => {
  const pixels = fourCodes.data.slice(), quad = locatePaper(fourCodes);
  const { width, height } = fourCodes;
  const raw = { width, height, data: pixels }, before = digest(pixels);
  expect(locatePaper(raw, { nativeResolution: true })).toEqual(corners);
  let nativeReads = 0, suppressed = 0;
  const source = { ...raw, data: observeFirstPixel(pixels, () => nativeReads++) };
  const preparation = { source, paper: () => ({ status: "ready", image: source, quad }) };
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    if (!nativeReads && qredPayloadFromScanResult(found) === seals[0]) {
      suppressed++;
      return null;
    }
    return found;
  });
  const onSeal = vi.fn();
  const result = createPageAlignedScanner(source, { preparation }).scan({
    deep: true, maxAttempts: 64, onSeal,
  });
  expect(suppressed).toBeGreaterThan(0);
  expect(nativeReads).toBeGreaterThan(0);
  expect(result).toHaveLength(4);
  expect(new Set(result.map(found => found.seal))).toEqual(new Set(seals));
  expect(onSeal.mock.calls.map(([seal]) => seal)).toEqual(
    result.map(found => found.seal));
  expect(onSeal.mock.calls.at(-1)[0]).toBe(seals[0]);
  const recovered = result.find(found => found.seal === seals[0]);
  const region = pageWatermarkRegions(4)[0];
  const expectedX = 60 + 1223 * region.x, expectedY = 60 + 1583 * region.y;
  expect(recovered.code.location.topLeftCorner.x).toBeCloseTo(expectedX, 5);
  expect(recovered.code.location.topLeftCorner.y).toBeCloseTo(expectedY, 5);
  expect(recovered.code.location.bottomRightCorner.x).toBeCloseTo(expectedX + 1223 * region.width, 5);
  expect(recovered.code.location.bottomRightCorner.y).toBeCloseTo(expectedY + 1583 * region.height, 5);
  expect(jsQR.mock.calls.length).toBeLessThanOrEqual(64);
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();
  expect(digest(pixels)).toBe(before);
}, 90000);

it("returns the three checkpoints without another matrix attempt when their deadline expires", () => {
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    return qredPayloadFromScanResult(found) === seals[0] ? null : found;
  });
  const observed = new Set();
  let active = true, attemptsAtExpiry = null;
  const result = createPageAlignedScanner(fourCodes).scan({ deep: true, maxAttempts: 20,
    shouldContinue: () => active,
    onSeal: seal => {
      observed.add(seal);
      if (observed.size === 3) {
        active = false;
        attemptsAtExpiry = jsQR.mock.calls.length;
      }
    } });
  expect(observed).toEqual(new Set(seals.slice(1)));
  expect(new Set(result.map(found => found.seal))).toEqual(observed);
  expect(jsQR).toHaveBeenCalledTimes(attemptsAtExpiry);
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();
}, 15000);

// A completed negative is reusable; a cancelled measurement is not.
// Exercise the actual missing-quadrant native-edge retry, not a separate
// call to locatePaper. Only the full-resolution edge reader touches pixel 0:
// all scored watermark regions lie strictly inside the prepared page.
it.each([false, true])("reuses native edge measurements only after completion (no border evidence: %s)", noBorder => {
  const pixels = fourCodes.data.slice(), quad = locatePaper(fourCodes);
  const { width, height } = fourCodes;
  if (noBorder) {
    for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]) {
      pixels.fill(255, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  const raw = { width, height, data: pixels }, before = digest(pixels);
  if (noBorder) expect(locatePaper(raw, { nativeResolution: true })).toBeNull();
  else expect(locatePaper(raw, { nativeResolution: true })).toEqual(corners);
  let nativeReads = 0;
  const source = { ...raw, data: observeFirstPixel(pixels, () => nativeReads++) };
  // Keep the same already-measured coarse outline for each retry. The
  // completed-negative fixture obscures only the four native corner probes,
  // not the page's earlier measured layout or its signed QR observations.
  const preparation = { source, paper: () => ({ status: "ready", image: source, quad }) };
  const scanner = createPageAlignedScanner(source, { preparation });
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    return qredPayloadFromScanResult(found) === seals[0] ? null : found;
  });
  const run = (shouldContinue = () => true) => {
    const observed = new Set();
    const result = scanner.scan({ deep: true, maxAttempts: 64, shouldContinue,
      onSeal: seal => observed.add(seal) });
    expect(observed).toEqual(new Set(seals.slice(1)));
    expect(new Set(result.map(found => found.seal))).toEqual(observed);
  };
  if (!noBorder) {
    // The first native corner read triggers cancellation at the next native
    // row check. Earlier coarse QR checkpoints must survive the deadline.
    run(() => nativeReads === 0);
    expect(nativeReads).toBeGreaterThan(0);
  }
  const prior = nativeReads;
  run();
  expect(nativeReads).toBeGreaterThan(prior);
  const completed = nativeReads;
  run();
  expect(nativeReads).toBe(completed);
  expect(digest(pixels)).toBe(before);
}, 90000);

// A full-page-only preview miss cannot disqualify a four-quadrant watermark.
// Keep real optical decoding and require every original fixture payload.
it("recovers all four distinct seals after a full-page-only preview miss", () => {
  const before = digest(fourCodes.data);
  const previewCheckpoint = vi.fn();
  expect(scanPageAlignedPreview(fourCodes, { onSeal: previewCheckpoint })).toEqual([]);
  expect(jsQR.mock.calls.length).toBeLessThanOrEqual(2);
  expect(previewCheckpoint).not.toHaveBeenCalled();
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();

  jsQR.mockClear();
  const onSeal = vi.fn();
  const result = scanPageAlignedImage(fourCodes, { deep: true, maxAttempts: 64, onSeal });
  expect(result).toHaveLength(4);
  expect(new Set(result.map(found => found.seal))).toEqual(new Set(seals));
  expect(new Set(onSeal.mock.calls.map(([seal]) => seal))).toEqual(new Set(seals));
  expect(jsQR.mock.calls.length).toBeLessThanOrEqual(64);
  expect(digest(fourCodes.data)).toBe(before);
}, 90000);

// A deep scan may retry the native-edge grid only once, before local grid
// refinement. A cached native outline is not evidence of a single retry:
// count reconstruction of the actual native homography, not outline reads.
// Make competing nonlegacy profiles share the same measured grid so two
// hypotheses really reach the missing-quadrant branch. Optical decoding and
// paper-edge measurement remain real; suppress one fixture payload on every
// grid to keep the retry unsuccessful. A second scan gets a fresh allowance.
it("retries the native grid once per deep scan across eligible competing profiles", () => {
  const before = digest(fourCodes.data);
  const quad = locatePaper(fourCodes);
  expect(quad).not.toEqual(corners);
  expect(locatePaper(fourCodes, { nativeResolution: true })).toEqual(corners);
  pageWatermarkRegions.mockImplementation((count, size, profile) =>
    profile?.legacy ? actualPageWatermarkRegions(count, size, profile)
      : actualPageWatermarkRegions(count));
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    return qredPayloadFromScanResult(found) === seals[0] ? null : found;
  });
  const preparation = { source: fourCodes, paper: () => ({ status: "ready", image: fourCodes, quad }) };
  const scanner = createPageAlignedScanner(fourCodes, { preparation });
  const nativeMapping = points => points.every(point =>
    corners.some(corner => point.x === corner.x && point.y === corner.y));

  for (let scan = 0; scan < 2; scan++) {
    pageHomography.mockClear();
    jsQR.mockClear();
    recoverRefinedQrRegion.mockClear();
    const onSeal = vi.fn();
    const result = scanner.scan({ deep: true, maxAttempts: 64, onSeal });
    expect(result).toHaveLength(3);
    expect(new Set(result.map(found => found.seal))).toEqual(new Set(seals.slice(1)));
    // Two complete eligible hypotheses, not just a cache hit or budget stop.
    expect(onSeal.mock.calls.slice(0, 6).map(([seal]) => seal)).toEqual([
      ...seals.slice(1), ...seals.slice(1),
    ]);
    const nativeOrders = pageHomography.mock.calls.flatMap(([points], i) =>
      nativeMapping(points) ? [pageHomography.mock.invocationCallOrder[i]] : []);
    // The competing hypothesis completed with room for another native attempt.
    expect(jsQR.mock.invocationCallOrder.filter(order =>
      order < onSeal.mock.invocationCallOrder[5]).length).toBeLessThan(64);
    expect(nativeOrders).toHaveLength(1);
    expect(nativeOrders[0]).toBeGreaterThan(onSeal.mock.invocationCallOrder[2]);
    expect(nativeOrders[0]).toBeLessThan(onSeal.mock.invocationCallOrder[3]);
    expect(recoverRefinedQrRegion).toHaveBeenCalled();
    expect(nativeOrders[0]).toBeLessThan(recoverRefinedQrRegion.mock.invocationCallOrder[0]);
    expect(jsQR.mock.calls.length).toBeLessThanOrEqual(64);
    expect(digest(fourCodes.data)).toBe(before);
  }
}, 90000);

// A native retry can decode a valid payload that was already checkpointed.
// Do not count or checkpoint it as the missing fourth seal. The positive
// native-only recovery above proves a genuinely new fourth seal is retained.
// Stop after the substituted duplicate passes the actual acceptance path so
// later hypotheses cannot obscure a duplicate checkpoint in this branch.
it("does not checkpoint an accepted duplicate from the native missing-quadrant retry", () => {
  const before = digest(fourCodes.data);
  const quad = locatePaper(fourCodes);
  expect(quad).not.toEqual(corners);
  const preparation = { source: fourCodes, paper: () => ({ status: "ready", image: fourCodes, quad }) };
  const isNative = points => points.every(point =>
    corners.some(corner => point.x === corner.x && point.y === corner.y));
  let coarseMisses = 0, substituted = 0, acceptedDuplicate = 0, active = true;
  const acceptPayload = vi.fn(seal => {
    if (substituted && seal === seals[1]) {
      acceptedDuplicate++;
      active = false;
    }
    return true;
  });
  jsQR.mockImplementation((...args) => {
    const found = actualJsQR(...args);
    if (qredPayloadFromScanResult(found) !== seals[0]) return found;
    if (!pageHomography.mock.calls.some(([points]) => isNative(points))) {
      coarseMisses++;
      return null;
    }
    substituted++;
    return { ...found, binaryData: [...qrPayloadBytes(seals[1])] };
  });
  const onSeal = vi.fn();
  const result = createPageAlignedScanner(fourCodes, { preparation, acceptPayload }).scan({
    deep: true, maxAttempts: 64, onSeal, shouldContinue: () => active,
  });
  expect(coarseMisses).toBeGreaterThan(0);
  expect(substituted).toBe(1);
  expect(acceptedDuplicate).toBe(1);
  expect(acceptPayload.mock.calls.at(-1)).toEqual([seals[1]]);
  expect(result.map(found => found.seal)).toEqual(seals.slice(1));
  expect(onSeal.mock.calls.map(([seal]) => seal)).toEqual(seals.slice(1));
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();
  expect(jsQR.mock.calls.length).toBeLessThanOrEqual(64);
  expect(digest(fourCodes.data)).toBe(before);
}, 90000);

// The native missing-quadrant retry must use the remaining matrix allowance,
// not a fresh budget. Calibrate the actual coarse matrix count with this
// fixture, then exercise exactly zero and one remaining attempts on the same
// scanner. A deadline at the third checkpoint must also prevent native work.
// A later coarse decode can also follow native mapping. Require the final
// attempt to recover the fourth payload at the native coordinates, and
// separately force a miss to catch retries that overspend the allowance.
it("shares the exact matrix allowance across coarse and native recovery", () => {
  const before = digest(fourCodes.data);
  const quad = locatePaper(fourCodes);
  expect(quad).not.toEqual(corners);
  const preparation = { source: fourCodes, paper: () => ({ status: "ready", image: fourCodes, quad }) };
  const scanner = createPageAlignedScanner(fourCodes, { preparation });
  const nativeOrders = () => pageHomography.mock.calls.flatMap(([points], i) =>
    points.every(point => corners.some(corner => point.x === corner.x && point.y === corner.y))
      ? [pageHomography.mock.invocationCallOrder[i]] : []);
  function run(maxAttempts, { stopAtNative = false, expireAtCheckpoint = false, decodeNative = false } = {}) {
    pageHomography.mockClear();
    jsQR.mockClear();
    recoverRefinedQrRegion.mockClear();
    let active = true, coarseMisses = 0;
    jsQR.mockImplementation((...args) => {
      if (nativeOrders().length) {
        if (decodeNative) return actualJsQR(...args);
        if (stopAtNative) active = false;
        return null;
      }
      const found = actualJsQR(...args);
      if (qredPayloadFromScanResult(found) === seals[0]) {
        coarseMisses++;
        return null;
      }
      return found;
    });
    const checkpoints = [];
    const result = scanner.scan({ deep: true, maxAttempts, shouldContinue: () => active,
      onSeal: seal => {
        checkpoints.push(seal);
        if (expireAtCheckpoint && checkpoints.length === 3) active = false;
      },
    });
    expect(coarseMisses).toBeGreaterThan(0);
    const expected = decodeNative ? [...seals.slice(1), seals[0]] : seals.slice(1);
    expect(result.map(found => found.seal)).toEqual(expected);
    expect(checkpoints).toEqual(expected);
    if (decodeNative) {
      const region = pageWatermarkRegions(4)[0];
      const { topLeftCorner } = result.at(-1).code.location;
      expect(topLeftCorner.x).toBeCloseTo(60 + 1223 * region.x, 5);
      expect(topLeftCorner.y).toBeCloseTo(60 + 1583 * region.y, 5);
    }
    expect(digest(fourCodes.data)).toBe(before);
    return { orders: nativeOrders(), matrices: [...jsQR.mock.invocationCallOrder] };
  }

  const calibration = run(64, { stopAtNative: true });
  expect(calibration.orders).toHaveLength(1);
  const coarseAttempts = calibration.matrices.filter(order => order < calibration.orders[0]).length;
  expect(coarseAttempts).toBeGreaterThanOrEqual(4);
  expect(coarseAttempts + 1).toBeLessThan(64);
  expect(calibration.matrices).toHaveLength(coarseAttempts + 1);

  const exhausted = run(coarseAttempts);
  expect(exhausted.orders).toEqual([]);
  expect(exhausted.matrices).toHaveLength(coarseAttempts);

  const oneLeft = run(coarseAttempts + 1);
  expect(oneLeft.orders).toHaveLength(1);
  expect(oneLeft.matrices).toHaveLength(coarseAttempts + 1);
  expect(oneLeft.matrices.filter(order => order > oneLeft.orders[0])).toHaveLength(1);

  const recovered = run(coarseAttempts + 1, { decodeNative: true });
  expect(recovered.orders).toHaveLength(1);
  expect(recovered.matrices).toHaveLength(coarseAttempts + 1);
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();

  const expired = run(coarseAttempts + 1, { expireAtCheckpoint: true });
  expect(expired.orders).toEqual([]);
  expect(expired.matrices).toHaveLength(coarseAttempts);
  expect(recoverRefinedQrRegion).not.toHaveBeenCalled();
}, 90000);

// Spending a matrix attempt on a weaker orientation leaves too few to read all four seals.
it("ranks the upside-down quadrants before using four matrix attempts", () => {
  const data = fourCodes.data.slice();
  new Uint32Array(data.buffer).reverse();
  const onSeal = vi.fn();
  const result = scanPageAlignedImage({ ...fourCodes, data }, { maxAttempts: 4, onSeal });
  expect(result.map(found => found.seal)).toEqual(seals);
  expect(onSeal.mock.calls.flat()).toEqual(seals);
  expect(jsQR).toHaveBeenCalledTimes(4);
});

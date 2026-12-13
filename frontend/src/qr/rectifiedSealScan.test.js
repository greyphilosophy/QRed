import { expect, it, vi } from "vitest";
import QRCode from "qrcode";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrData } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { shadowedPrint } from "./testSupport/shadowedPrint.js";
import { scanRectifiedSeal, createRectifiedSealScanner, prepareCurvedPageScan } from "./rectifiedSealScan.js";
import { promotedPhotoMethods } from "./photoScanPlan.js";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import { pageWatermarkRegions } from "./watermarkLayout.js";
import * as versionField from "./rectifiedQrVersion.js";
import { alignmentCenters } from "./qrLowLevel.js";
import * as bend from "./bentModuleGrid.js";
import * as adaptive from "./adaptiveGrid.js";
import * as alignment from "./qrAlignmentRefinement.js";
import * as moduleSamples from "./rectifiedModuleSamples.js";
import * as pageGeometry from "./paperGeometry.js";
import { createPageAlignedScanner } from "./pageAlignedScan.js";
import * as watermarkFilter from "./watermarkFilter.js";
import * as recovery from "./pageAlignedRecovery.js";
import * as shadowGrid from "./shadowedGrid.js";

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";

// Every page inset and quadrant needs an independent finder check. A miss
// should not reproject the entire center of each 900 × 900 working square.
it("projects only the three finder corners on a miss and remembers the result", () => {
  const width = 900, height = 900;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let projections = 0;
  const pageMapping = (u, v) => {
    projections++;
    return { x: u * width, y: v * height };
  };
  const scan = createRectifiedSealScanner({ data, width, height },
    { pageMapping, regions: pageWatermarkRegions(1) });
  expect(scan({ searchRadius: 12 })).toBeNull();
  expect(scan.assessment()).toEqual({ status: "unavailable", reason: "no-grid" });
  expect(projections).toBeGreaterThan(0);
  expect(projections).toBeLessThan(width * height / 4);
  const initial = projections;
  expect(scan()).toBeNull();
  expect(projections).toBe(initial);
});

async function signedPrintSymbol() {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic bowed print. ".repeat(40), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], { version: 31, errorCorrectionLevel: "L" });
  return { symbol, seal: seals[0] };
}

// A partly covered finder still needs consistent module spacing and a BCH-readable
// version. A plausible corner alone must not spend the scan budget fitting a grid.
it.each([
  ["consistent spacing", 7, false, true],
  ["an oversized finder", 11, false, false],
  ["both version fields erased", 7, true, false],
])("checks a partly covered QR finder with %s before alignment", async (_, width, eraseVersion, accepted) => {
  const { symbol, seal } = await signedPrintSymbol();
  const { modules } = symbol;
  const inVersionField = (row, col) => row < 6 && col >= modules.size - 11 && col < modules.size - 8;
  const image = shadowedPrint({ modules: {
    size: modules.size,
    get(row, col) {
      if (eraseVersion && (inVersionField(row, col) || inVersionField(col, row))) return false;
      if (row >= width || col >= width) return modules.get(row, col);
      // Cover the same two rows of the top-left finder at either magnification.
      const r = Math.floor(row * 7 / width), c = Math.floor(col * 7 / width);
      return r !== 1 && r !== 2 && modules.get(r, c);
    },
  } }, 8);
  const read = vi.spyOn(versionField, "readRectifiedQrVersion");
  const fit = vi.spyOn(alignment, "refineQrModuleGrid");
  try {
    const scan = createRectifiedSealScanner(image, { regions: pageWatermarkRegions(1) });
    const result = scan({ searchRadius: 12 });
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.results[0].value).toBe(eraseVersion ? undefined : 31);
    if (accepted) {
      expect(fit).toHaveBeenCalled();
      expect(result?.seal).toBe(seal);
    } else {
      expect(fit).not.toHaveBeenCalled();
      expect(result).toBeNull();
      expect(scan.assessment().reason).toBe("no-grid");
    }
  } finally {
    fit.mockRestore();
    read.mockRestore();
  }
}, 15_000);

// When alignment extrapolation drifts by more than half a module on bowed
// paper, sample the observed finders first. A noisy finder can itself be
// displaced, so keep the alignment-only map available within the same fit.
it.each([
  ["bowed paper", .008, false],
  ["a displaced finder", 0, true],
])("recovers from the first grid fit with %s", async (_, bow, displaced) => {
  const { symbol, seal } = await signedPrintSymbol();
  const { modules } = symbol;
  // Move only the top-left finder one module right, leaving the payload intact.
  const image = shadowedPrint(displaced ? { modules: {
    size: modules.size,
    get(row, col) {
      if (row < 7 && col < 8) return col > 0 && modules.get(row, col - 1);
      return modules.get(row, col);
    },
  } } : symbol, 8, { bow });
  const fit = vi.spyOn(alignment, "refineQrModuleGrid");
  let finderPixels;
  const normalize = watermarkFilter.normalizeWatermarkLuminance;
  const normalized = vi.spyOn(watermarkFilter, "normalizeWatermarkLuminance").mockImplementation((...args) => {
    const gray = normalize(...args);
    finderPixels ??= gray.slice();
    return gray;
  });
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples");
  try {
    const scan = createRectifiedSealScanner(image, { regions: pageWatermarkRegions(1) });
    const result = scan({ searchRadius: 12 });
    expect(fit).toHaveBeenCalledOnce();
    const { finderModuleMap, moduleMap } = fit.mock.results[0].value;
    expect(finderModuleMap).toBeTypeOf("function");
    expect(finderModuleMap).not.toBe(moduleMap);
    // With clear finders the rectified grid can recover the seal directly.
    // Spending the first attempt on native contrast can exhaust a short scan.
    expect(samples.mock.calls[0][0] === normalized.mock.results[0].value).toBe(true);
    // Each finder uses local paper tiles, including a partial tile on the
    // right and bottom edges. Filling the rest of the page must change only
    // pixels outside the largest finder search and its smoothing neighbors.
    const complete = samples.mock.calls[0][0];
    expect(finderPixels.some((value, i) => value !== complete[i])).toBe(true);
    for (const [left, top] of [[0, 0], [715, 0], [0, 715]]) {
      for (let y = top; y < top + 185; y++) {
        const start = y * 900 + left;
        expect(finderPixels.subarray(start, start + 185).every((v, x) => v === complete[start + x])).toBe(true);
      }
    }
    const maps = samples.mock.calls.map(call => call[3]);
    expect(maps[0]).toBe(finderModuleMap);
    if (displaced) {
      expect(maps.at(-1)).toBe(moduleMap);
    } else {
      expect(maps).toHaveLength(1);
    }
    expect(result?.seal).toBe(seal);
    await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
      status: "VALID", signature_valid: true,
    });
  } finally {
    samples.mockRestore();
    normalized.mockRestore();
    fit.mockRestore();
  }
}, 20_000);

// A bowed sheet can move real alignment marks outside the affine fit. With
// two partly covered finders, use the measured bend only when the version,
// finder spacing and independently observed alignment marks support it.
it.each([true, false])("checks a bent QR with two obscured finders (corner mark present: %s)", async marked => {
  const { symbol: { modules }, seal } = await signedPrintSymbol();
  const corner = alignmentCenters(31).at(-1);
  const image = shadowedPrint({ modules: {
    size: modules.size,
    get(row, col) {
      if (col < 7 && (row === 1 || row === 2)) return false;
      if (col >= modules.size - 7 && (row === 4 || row === 5)) return false;
      if (!marked && Math.abs(row - corner) <= 2 && Math.abs(col - corner) <= 2) return false;
      return modules.get(row, col);
    },
  } }, 8, { cornerBend: .065 });
  const fit = vi.spyOn(alignment, "refineQrModuleGrid");
  const warp = vi.spyOn(bend, "bentModuleGrid");
  try {
    const scan = createRectifiedSealScanner(image, { regions: pageWatermarkRegions(1) });
    const result = scan({ searchRadius: 12 });
    expect(fit).toHaveBeenCalled();
    expect(fit.mock.calls[0][3]).toBe(31);
    expect(fit.mock.results[0].value).toBeTruthy();
    if (marked) {
      expect(warp).toHaveBeenCalled();
      expect(result?.seal).toBe(seal);
      await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
        status: "VALID", signature_valid: true,
      });
    } else {
      // Removing just the displaced 5x5 mark leaves the same readable version.
      // An independent recovery is fine, but the missing bend cannot be invented.
      expect(warp).not.toHaveBeenCalled();
      if (result) expect(result.seal).toBe(seal);
    }
  } finally {
    warp.mockRestore();
    fit.mockRestore();
  }
}, 15_000);

// When the measured outlines disagree by more than 2.5% of the frame,
// promote the curved scan before ordinary QR attempts consume its budget.
// A slight bow alone should not change the order.
it.each([[0, false], [.008, false], [.018, true]])(
  "prioritizes curved recovery from measured outline differences (bow %s)", async (bow, preferred) => {
    const { symbol, seal } = await signedPrintSymbol();
    const image = shadowedPrint(symbol, 8, { bow });
    const preparation = createPhotoScanPreparation(image);
    const paper = preparation.paper();
    expect(paper.status).toBe("ready");
    const curved = prepareCurvedPageScan(image, paper.mapping, () => true, { preparation });
    expect(curved?.preferred).toBe(preferred);
    expect(promotedPhotoMethods({ curved }).map(method => method.stage))
      .toEqual(preferred ? ["curved-page"] : []);
    if (preferred) expect(curved.scan({ searchRadius: 12 })?.seal).toBe(seal);
  }, 20_000);

it("authenticates a bowed warm-lit print against a ridged background from pixels alone", async () => {
  const { symbol, seal } = await signedPrintSymbol();
  const image = shadowedPrint(symbol, 8, { bow: .018 });
  const alternative = prepareCurvedPageScan(image, null, () => true);
  expect(alternative?.preferred).toBe(true);
  const result = alternative.scan({ searchRadius: 12 });
  expect(result?.seal).toBe(seal);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true,
  });
}, 20000);

// A curved sheet can also have uneven illumination. Keep the
// measured bend for the shadow reader instead of falling back
// to the less accurate, locally interpolated grid.
it("recovers a bowed, shaded print when optional grid remeasurement is unavailable", async () => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic soft-surface print. ".repeat(40), encodingStrategy: "plaintext",
    timestamp: "2026-11-18T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], { version: 33, errorCorrectionLevel: "L" });
  const image = shadowedPrint(symbol, 20, { bow: .018, cornerBend: .065, overprint: true, panelSize: 35 });
  // Initial public-pattern measurements already describe the bend. Further
  // remeasurement can fail on covered marks; keep the actual pixel readers,
  // parity recovery and signature verification, but make that refit unavailable.
  const refit = vi.spyOn(shadowGrid, "refineShadowGrid").mockReturnValue(null);
  let result;
  try {
    result = prepareCurvedPageScan(image, null, () => true)?.scan({ searchRadius: 12 });
  } finally { refit.mockRestore(); }
  expect(result?.seal).toBe(seals[0]);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true,
  });
}, 20000);

async function overprintedWatermark(panelSize) {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic overprinted watermark. ".repeat(30), encodingStrategy: "plaintext",
    timestamp: "2026-11-11T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], { version: 31, errorCorrectionLevel: "L" });
  return { image: shadowedPrint(symbol, 8, { overprint: true, panelSize }), seal: seals[0] };
}

it.each([0, 25, 35])("authenticates a shaded overprinted watermark (opaque panel width %i)", async panelSize => {
  const { image, seal } = await overprintedWatermark(panelSize);
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples");
  const recover = vi.spyOn(recovery, "recoverSampledQrMatrix");
  let result;
  try {
    result = scanRectifiedSeal(image, { searchRadius: 12 });
    // The navigation panel obscures part of a finder. Trying the rectified
    // grid first can spend the remaining budget before native pixels are read.
    expect(samples.mock.calls[0][0] === image.data).toBe(true);
    const exposed = recover.mock.calls.findIndex(([, , , options]) => options?.bitReliability);
    expect(exposed).toBeGreaterThanOrEqual(0);
    if (panelSize) {
      expect(recover.mock.results[exposed].value).toBeNull();
      const shadowReads = recover.mock.calls.flatMap(([, , , options], index) =>
        options?.rankedOutliers ? [index] : []);
      expect(shadowReads).toHaveLength(1);
      expect(shadowReads[0]).toBeGreaterThan(exposed);
      expect(recover.mock.results[shadowReads[0]].value?.seal).toBe(seal);
    } else {
      expect(recover.mock.results[exposed].value?.seal).toBe(seal);
    }
  } finally {
    samples.mockRestore();
    recover.mockRestore();
  }
  expect(result?.seal).toBe(seal);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ status: "VALID", signature_valid: true });
  await expect(verifyQRedSeals([result.seal], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
    .resolves.toMatchObject({ status: "INVALID" });
}, 20000);

// Even correctly located markers can cross a deep shadow. Try
// its edge-based contrast reader once for this page layout.
it("retries an interrupted shadow read and skips a completed miss for the same page layout", async () => {
  const { image } = await overprintedWatermark(35);
  const scan = createRectifiedSealScanner(image);
  let running = true;
  // Exercise the interruption and cache behavior even on a now-readable print.
  const miss = vi.spyOn(recovery, "recoverSampledQrMatrix").mockReturnValue(null);
  const refine = vi.spyOn(shadowGrid, "refineShadowGrid").mockReturnValue(null)
    .mockImplementationOnce(() => { running = false; return null; });
  const collect = moduleSamples.collectModuleSamples;
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples").mockImplementation((data, width, ...args) => {
    if (width === 900) running = false;
    return collect(data, width, ...args);
  });
  try {
    for (const [searchRadius, calls] of [[12, 1], [39, 2], [39, 2]]) {
      running = true;
      expect(scan({ searchRadius, shouldContinue: () => running })).toBeNull();
      expect(refine).toHaveBeenCalledTimes(calls);
    }
  } finally { samples.mockRestore(); refine.mockRestore(); miss.mockRestore(); }
}, 20000);

it("authenticates an overprinted seal when one corner of the paper bends inward", async () => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Invoice line 100.50, item 42. ".repeat(30), encodingStrategy: "plaintext",
    timestamp: "2026-11-11T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], { version: 31, errorCorrectionLevel: "L" });
  const image = shadowedPrint(symbol, 8, { cornerBend: .065, overprint: true });
  const result = scanRectifiedSeal(image, { searchRadius: 12 });
  expect(result?.seal).toBe(seals[0]);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ status: "VALID", signature_valid: true });
  await expect(verifyQRedSeals([result.seal], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
    .resolves.toMatchObject({ status: "INVALID" });
}, 20000);

// Preserve the narrow estimate first. A wider neighborhood is less
// sensitive to foreground/resampling; reuse it for two nearby cuts.
it.each([25, 29])("recovers a shadowed print with grain %i through real finder fitting and local retries", async grain => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic image-level local contrast recovery. ".repeat(30),
    encodingStrategy: "plaintext", timestamp: "2026-11-04T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], {
    version: 31, errorCorrectionLevel: "L",
  });
  const image = shadowedPrint(symbol, grain), original = image.data.slice();
  // Observe calls without replacing the pixel classifier or any geometry.
  const classify = vi.spyOn(moduleSamples, "classifyLocalModuleSamples");
  const measure = vi.spyOn(moduleSamples, "measureLocalModuleContrast");
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples");
  let result;
  try {
    result = scanRectifiedSeal(image, { searchRadius: 12 });
    if (grain === 29) {
      const retry = classify.mock.calls.find(([, options]) => options.thresholdFraction === 0.4);
      expect(retry).toBeDefined();
      const [observations, options] = retry;
      const related = classify.mock.calls.filter(([candidate]) => candidate === observations);
      expect(related.map(([, cut]) => cut.thresholdFraction)).toEqual([0.5, 0.5, 0.4]);
      const calibrations = measure.mock.calls.flatMap(([candidate, settings], index) =>
        candidate === observations ? [{ radius: settings.radius, result: measure.mock.results[index].value }] : []);
      expect(calibrations.map(item => item.radius)).toEqual([8, 12]);
      expect(related[0][1].contrast).toBe(calibrations[0].result);
      expect(related[1][1].contrast).toBe(calibrations[1].result);
      expect(options.contrast).toBe(calibrations[1].result);
      expect(samples.mock.results.filter(item => item.value === observations)).toHaveLength(1);
    }
    if (grain === 25) expect(samples.mock.calls.every(([, width, height]) => width === 900 && height === 900)).toBe(true);
  } finally { classify.mockRestore(); measure.mockRestore(); samples.mockRestore(); }
  expect(result?.seal).toBe(seals[0]);
  expect(image.data.every((value, index) => value === original[index])).toBe(true);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true,
  });
}, 20000);

async function nativeRetryPrint() {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic native-pixel retry. ".repeat(30), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], {
    version: 31, errorCorrectionLevel: "L",
  });
  return { image: shadowedPrint(symbol, 0), seal: seals[0] };
}

// Keep fitting public QR patterns on the bounded square copy, but do
// not require its resampling blur to determine the observed modules.
// Smaller camera frames can lose the narrow gap between pale QR ink
// and text when warped a second time. Read the original pixels through
// that same measured map only after the established fast path misses.
// Bilinear camera resizing can soften the native modules too. Allow
// one measured edge-emphasis retry, still under the shared deadline.
it.each([false, true])("recovers original pixels after rectified evidence is lost (edge retry %s)", async sharpOnly => {
  const { image, seal } = await nativeRetryPrint();
  const original = image.data.slice();
  const collect = moduleSamples.collectModuleSamples;
  let nativeCalls = 0;
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples").mockImplementation((gray, width, height, map, version) => {
    const observations = collect(gray, width, height, map, version);
    // Model evidence lost during rectification, without substituting any
    // expected bits into the retry. The source photograph remains intact.
    if (width === 900 || (sharpOnly && ++nativeCalls === 1)) observations.values.fill(0);
    return observations;
  });
  let result;
  try {
    result = scanRectifiedSeal(image, { searchRadius: 12 });
    expect(samples.mock.calls.map(([, width, height]) => [width, height]))
      .toEqual([[900, 900], [image.width, image.height],
        ...(sharpOnly ? [[image.width, image.height]] : [])]);
  } finally { samples.mockRestore(); }
  expect(result?.seal).toBe(seal);
  expect(image.data.every((value, index) => value === original[index])).toBe(true);
  expect(result.code.location.bottomRightCorner.y).toBeGreaterThan(900);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true,
  });
  await expect(verifyQRedSeals([result.seal], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
    .resolves.toMatchObject({ status: "INVALID" });
}, 20000);

// The native retry allocates full-frame buffers. A rectified miss must not
// trigger those allocations above 12 MP, even for a small page in a large photo.
it.each([4000, 4001])("bounds native sampling after a rectified miss on a 3000 × %i frame", async height => {
  const { image, seal } = await nativeRetryPrint();
  const { mapping } = createPhotoScanPreparation(image).paper();
  // Pad the same print without changing the measured page geometry or its pixels.
  const width = 3000, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < image.height; y++) {
    const start = y * image.width * 4;
    data.set(image.data.subarray(start, start + image.width * 4), y * width * 4);
  }
  const scan = createRectifiedSealScanner({ data, width, height }, { pageMapping: mapping });
  const collect = moduleSamples.collectModuleSamples;
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples").mockImplementation((...args) => {
    const observations = collect(...args);
    if (args[1] === 900) observations.values.fill(0);
    return observations;
  });
  const normalize = vi.spyOn(watermarkFilter, "normalizeWatermarkLuminance");
  try {
    const result = scan({ searchRadius: 12 });
    expect(samples.mock.calls[0].slice(1, 3)).toEqual([900, 900]);
    const native = samples.mock.calls.filter(([, w]) => w === width);
    const buffers = normalize.mock.calls.filter(([, w]) => w === width);
    if (height === 4000) {
      expect(buffers.length).toBe(1);
      expect(native.length).toBe(1);
      expect(result?.seal).toBe(seal);
      await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ signature_valid: true });
    } else {
      expect(buffers.length).toBe(0);
      expect(native.length).toBe(0);
      expect(result).toBeNull();
      expect(scan.assessment()).toEqual({ status: "miss", reason: "sampling-miss" });
    }
  } finally { normalize.mockRestore(); samples.mockRestore(); }
}, 20000);

// A narrow miss stays eligible for a wider later pass. Caching it as a
// permanent failure would discard a readable page with displaced markers.
it("retries a completed narrow alignment miss on the same photo with a wider search", async () => {
  const { image, seal } = await nativeRetryPrint();
  const scan = createRectifiedSealScanner(image);
  const refine = alignment.refineQrModuleGrid;
  const fits = vi.spyOn(alignment, "refineQrModuleGrid").mockImplementation((...args) =>
    args[4].searchRadius === 12 ? null : refine(...args));
  try {
    expect(scan({ searchRadius: 12 })).toBeNull();
    expect(scan.assessment()).toEqual({ status: "miss", reason: "alignment-miss" });
    const result = scan({ searchRadius: 39 });
    expect(result?.seal).toBe(seal);
    expect(scan.assessment()).toEqual({ status: "recovered", reason: "recovered" });
    await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ signature_valid: true });
  } finally { fits.mockRestore(); }
}, 20000);

// Never sharpen the retained photo in place. If the deadline expires as
// sharpening finishes, keep the completed buffer for this request alone
// and wait for a fresh budget before sampling it.
it("resumes with the completed sharpened buffer after expiry and isolates the next request", async () => {
  const { image, seal } = await nativeRetryPrint();
  const original = image.data.slice();
  const sharpen = moduleSamples.sharpenModuleLuminance, collect = moduleSamples.collectModuleSamples;
  let running = true, completed;
  const sharpening = vi.spyOn(moduleSamples, "sharpenModuleLuminance").mockImplementation((...args) => {
    completed = sharpen(...args);
    running = false;
    return completed;
  });
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples").mockImplementation((...args) => {
    const observations = collect(...args);
    if (args[0] !== completed) observations.values.fill(0);
    return observations;
  });
  try {
    const scan = createRectifiedSealScanner(image);
    const shouldContinue = () => running;
    expect(scan({ searchRadius: 12, shouldContinue })).toBeNull();
    expect(scan.assessment()).toEqual({ status: "interrupted", reason: "deadline" });
    expect(completed).toHaveLength(image.width * image.height);
    const first = completed;
    expect(samples.mock.calls.some(([gray]) => gray === first)).toBe(false);
    running = true;
    const result = scan({ searchRadius: 39, shouldContinue });
    expect(sharpening).toHaveBeenCalledOnce();
    expect(samples.mock.calls.at(-1)[0] === first).toBe(true);
    expect(result?.seal).toBe(seal);
    await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ signature_valid: true });
    expect(createRectifiedSealScanner(image)({ searchRadius: 12, shouldContinue })).toBeNull();
    expect(sharpening).toHaveBeenCalledTimes(2);
    expect(completed).not.toBe(first);
    expect(image.data.every((value, index) => value === original[index])).toBe(true);
  } finally { samples.mockRestore(); sharpening.mockRestore(); }
}, 20000);

it("does not start native sampling after the shared deadline expires", async () => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic native-pixel deadline. ".repeat(30), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], {
    version: 31, errorCorrectionLevel: "L",
  });
  let running = true;
  const collect = moduleSamples.collectModuleSamples;
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples").mockImplementation((...args) => {
    const observations = collect(...args);
    running = false;
    return observations;
  });
  try {
    expect(scanRectifiedSeal(shadowedPrint(symbol, 0), {
      searchRadius: 12, shouldContinue: () => running,
    })).toBeNull();
    expect(samples).toHaveBeenCalledTimes(1);
    expect(samples.mock.calls[0].slice(1, 3)).toEqual([900, 900]);
  } finally { samples.mockRestore(); }
}, 20000);

// Share only measured preparation within one frozen photo request. The wider
// retry must not rebuild the same page warp, normalized pixels and finder
// observations after the earlier narrow search has already paid for them.
// This closure is never retained across photographs or camera frames.
it("reuses measured preparation across narrow and wide attempts on one frozen photo only", async () => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic request-local preparation. ".repeat(30), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], { version: 31, errorCorrectionLevel: "L" });
  const image = shadowedPrint(symbol, 0), original = image.data.slice();
  const locate = vi.spyOn(pageGeometry, "locatePaper");
  const normalize = vi.spyOn(watermarkFilter, "normalizeWatermarkLuminance");
  try {
    const scan = createRectifiedSealScanner(image);
    expect(scan.assessment()).toEqual({ status: "untried", reason: "not-started" });
    // Construction and an already-expired call do no pixel work.
    expect(scan({ shouldContinue: () => false })).toBeNull();
    expect(scan.assessment()).toEqual({ status: "interrupted", reason: "deadline" });
    expect(locate).not.toHaveBeenCalled();
    expect(scan({ searchRadius: 12 })?.seal).toBe(seals[0]);
    // Expose only the latest preparation/outcome category, never source pixels
    // or recovered data.
    expect(scan.assessment()).toEqual({ status: "recovered", reason: "recovered" });
    const assessment = scan.assessment();
    expect(Object.keys(assessment).sort()).toEqual(["reason", "status"]);
    assessment.status = "tampered";
    expect(scan.assessment()).toEqual({ status: "recovered", reason: "recovered" });
    const preparedCount = normalize.mock.calls.length;
    expect(preparedCount).toBeGreaterThan(0);
    expect(scan({ searchRadius: 39 })?.seal).toBe(seals[0]);
    expect(locate).toHaveBeenCalledTimes(1);
    expect(normalize).toHaveBeenCalledTimes(preparedCount);
    expect(image.data.every((value, index) => value === original[index])).toBe(true);
    // Even identical source pixels in another request get independent state.
    expect(createRectifiedSealScanner(image)({ searchRadius: 12 })?.seal).toBe(seals[0]);
    expect(locate).toHaveBeenCalledTimes(2);
    expect(normalize).toHaveBeenCalledTimes(preparedCount * 2);
  } finally { locate.mockRestore(); normalize.mockRestore(); }
}, 20000);

// The edge-emphasis retry shares the same deadline as native sampling.
it("retains completed native normalization after a narrow deadline without starting sharpening", async () => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic interrupted native preparation. ".repeat(30), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z",
  });
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], { version: 31, errorCorrectionLevel: "L" });
  const image = shadowedPrint(symbol, 0), nativeBuffers = [];
  let running = true;
  const collect = moduleSamples.collectModuleSamples;
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples").mockImplementation((gray, width, ...args) => {
    const observed = collect(gray, width, ...args);
    if (width === image.width) { nativeBuffers.push(gray); running = false; }
    return observed;
  });
  const decode = vi.spyOn(recovery, "recoverSampledQrMatrix").mockReturnValue(null);
  const normalize = vi.spyOn(watermarkFilter, "normalizeWatermarkLuminance");
  const sharpen = vi.spyOn(moduleSamples, "sharpenModuleLuminance");
  try {
    const scan = createRectifiedSealScanner(image);
    expect(scan({ searchRadius: 12, shouldContinue: () => running })).toBeNull();
    running = true;
    expect(scan({ searchRadius: 39, shouldContinue: () => running })).toBeNull();
    expect(nativeBuffers).toHaveLength(2);
    expect(nativeBuffers[1]).toBe(nativeBuffers[0]);
    expect(normalize.mock.calls.filter(([, width]) => width === image.width)).toHaveLength(1);
    expect(sharpen).not.toHaveBeenCalled();
  } finally { samples.mockRestore(); decode.mockRestore(); normalize.mockRestore(); sharpen.mockRestore(); }
}, 20000);

it("does not repeatedly locate absent paper in the same request", () => {
  const image = { width: 180, height: 180, data: new Uint8ClampedArray(180 * 180 * 4).fill(255) };
  const locate = vi.spyOn(pageGeometry, "locatePaper");
  try {
    const scan = createRectifiedSealScanner(image);
    expect(scan({ searchRadius: 12 })).toBeNull();
    expect(scan.assessment()).toEqual({ status: "unavailable", reason: "no-page" });
    expect(scan({ searchRadius: 39 })).toBeNull();
    expect(locate).toHaveBeenCalledTimes(1);
  } finally { locate.mockRestore(); }
});

it("shares photographed paper geometry with the aligned inspector and honors an explicit mapping", async () => {
  const { image, seal } = await overprintedWatermark(0);
  const preparation = createPhotoScanPreparation(image), locate = vi.spyOn(pageGeometry, "locatePaper");
  try {
    const aligned = createPageAlignedScanner(image, { preparation });
    expect(aligned.inspect().status).toBe("ready");
    const observed = preparation.paper(), onMapping = vi.fn();
    const scan = createRectifiedSealScanner(image, { preparation, onMapping });
    const result = scan({ searchRadius: 12 });
    expect(result?.seal).toBe(seal);
    expect(onMapping).toHaveBeenCalledWith(observed.mapping);
    expect(locate).toHaveBeenCalledOnce();
    expect(scan.assessment()).toEqual({ status: "recovered", reason: "recovered" });
    await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ status: "VALID" });

    // An explicit curved/quadrant mapping already supplies geometry and
    // must not require a successful straight-paper observation.
    const unavailable = { source: image, paper: vi.fn(() => { throw new Error("Straight map requested"); }) };
    const mapped = createRectifiedSealScanner(image, { preparation: unavailable, pageMapping: observed.mapping });
    expect(mapped({ searchRadius: 12 })?.seal).toBe(seal);
    expect(unavailable.paper).not.toHaveBeenCalled();
    expect(() => createRectifiedSealScanner({ ...image }, { preparation })).toThrow("another image");
  } finally { locate.mockRestore(); }
}, 20000);

function finderPhoto(size, background, levelAt) {
  const width = 1350, height = 1750, data = new Uint8ClampedArray(width * height * 4).fill(255);
  const [region] = pageWatermarkRegions(1);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const col = Math.floor((x / width - region.x) / region.width * size);
    const row = Math.floor((y / height - region.y) / region.height * size);
    const level = row >= 0 && row < size && col >= 0 && col < size ? levelAt(row, col) : background;
    const index = (y * width + x) * 4;
    data[index] = data[index + 1] = data[index + 2] = level;
  }
  return createRectifiedSealScanner({ width, height, data }, {
    pageMapping: (u, v) => ({ x: u * width, y: v * height }), regions: [region],
  });
}

// Dense page content can form a stronger finder triple than the damaged
// QR corners. Search each corner independently so a mid-page match cannot
// redirect version reading or stand in for missing corner evidence.
it.each([
  ["damaged corners alone", false, true],
  ["damaged corners and stronger interior finders", true, true],
  ["interior finders alone", true, false],
])("checks the printed QR with %s", async (_, decoys, corners) => {
  const { symbol: { modules }, seal } = await signedPrintSymbol();
  const { size } = modules;
  const interior = [[40, 40], [40, 94], [94, 40]];
  const scan = finderPhoto(size, 255, (row, col) => {
    if (decoys) {
      for (const [r, c] of interior) {
        if (row >= r && row < r + 7 && col >= c && col < c + 7)
          return modules.get(row - r, col - c) ? 195 : 240;
      }
    }
    const top = row < 7 && (col < 7 || col >= size - 7);
    const bottom = row >= size - 7 && col < 7;
    // Erase one row in each real finder or remove all three completely.
    if ((top && (!corners || row === 1)) || (bottom && (!corners || row === size - 6))) return 240;
    return modules.get(row, col) ? 195 : 240;
  });
  const read = vi.spyOn(versionField, "readRectifiedQrVersion");
  try {
    const result = scan({ searchRadius: 12 });
    if (!corners) {
      expect(result).toBeNull();
      expect(scan.assessment().reason).toBe("no-grid");
      expect(read).not.toHaveBeenCalled();
      return;
    }
    expect(read).toHaveBeenCalledOnce();
    const [, side, found] = read.mock.calls[0];
    const [tl, tr, bl] = found;
    expect(Math.max(tl.x, tl.y, side - tr.x, tr.y, bl.x, side - bl.y)).toBeLessThan(side / 4);
    expect(read.mock.results[0].value).toBe(31);
    expect(result?.seal).toBe(seal);
    await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({
      status: "VALID", signature_valid: true,
    });
  } finally { read.mockRestore(); }
}, 15_000);

// A logo can hide a whole finder. Use the two visible ones to locate the
// version fields and search for independent alignment evidence. A missing
// version or an unsupported fit must stop the retry before reading payloads.
function coveredFinderPhoto({ modules }, hide, damage) {
  const { size } = modules;
  const marker = (row, col) => row < 7 && col < 7 ? 0 : row < 7 && col >= size - 7 ? 1 :
    row >= size - 7 && col < 7 ? 2 : -1;
  const field = (r, c) => r < 6 && c >= size - 11 && c < size - 8;
  return finderPhoto(size, 206, (row, col) => {
    const finder = marker(row, col), version = field(row, col) || field(col, row);
    if (finder === hide || (damage === "second finder" && finder === 1)) return 42;
    if ((damage === "version" && version) || (damage === "grid" && !version && finder === -1)) return 206;
    return modules.get(row, col) ? 197 : 206;
  });
}

// A faint or hidden finder can need smoothing for alignment. Read the
// original through the adaptive grid before a rectified pass can hide
// the loss of that recovery path by decoding the same seal.
async function expectAdaptiveRecovery(scan, seal) {
  const reader = vi.spyOn(adaptive, "recoverAdaptiveGrid");
  const samples = vi.spyOn(moduleSamples, "collectModuleSamples");
  let result;
  try {
    result = scan({ searchRadius: 12 });
    expect(reader).toHaveBeenCalledOnce();
    expect(reader.mock.results[0].value?.seal).toBe(seal);
    expect(samples).not.toHaveBeenCalled();
  } finally {
    samples.mockRestore();
    reader.mockRestore();
  }
  expect(result?.seal, scan.assessment().reason).toBe(seal);
  await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ signature_valid: true });
}

it.each([0, 1, 2])("recovers a low contrast watermark with finder %i covered", async hide => {
  const { symbol, seal } = await signedPrintSymbol();
  await expectAdaptiveRecovery(coveredFinderPhoto(symbol, hide), seal);
}, 15000);

// Smoothing can make all three finders look strong even when the
// original ink is only seven gray levels darker than the paper.
it("keeps adaptive sampling first for three faint but intact finders", async () => {
  const { symbol, seal } = await signedPrintSymbol();
  const { modules } = symbol;
  const scan = finderPhoto(modules.size, 206, (row, col) => modules.get(row, col) ? 199 : 206);
  await expectAdaptiveRecovery(scan, seal);
}, 15000);

it.each([["second finder", "no-grid"], ["version", "no-grid"], ["grid", "alignment-miss"]])(
  "rejects a covered finder without supporting %s evidence", async (damage, reason) => {
    const { symbol } = await signedPrintSymbol();
    const scan = coveredFinderPhoto(symbol, 0, damage);
    expect(scan({ searchRadius: 12 })).toBeNull();
    expect(scan.assessment().reason).toBe(reason);
  });

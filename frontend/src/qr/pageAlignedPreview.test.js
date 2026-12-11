import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import jsQR from "jsqr";
import { locatePaper, pageHomography, pageWatermarkRegions, paperBrightnessMap, sampledMatrix,
  scanPageAlignedImage, scanPageAlignedPreview } from "./pageAlignedScan.js";
import { readErasedQrMatrix } from "./qrErasureRecovery.js";
import { recoverRefinedQrRegion } from "./pageAlignedRecovery.js";
import { createQRedQrData } from "../qredQr.js";
import { encodeChunk, sealString } from "../sealFormat.js";
import { bannerReference, framedBanner, renderBanner } from "./testSupport/blackBannerFixture.js";

vi.mock("jsqr", () => ({ default: vi.fn(() => null) }));
vi.mock("./qrErasureRecovery.js", () => ({ readErasedQrMatrix: vi.fn(() => null) }));
vi.mock("./pageAlignedRecovery.js", () => ({ recoverRefinedQrRegion: vi.fn(() => null) }));

const actualJsQR = (await vi.importActual("jsqr")).default;
const actualRead = (await vi.importActual("./qrErasureRecovery.js")).readErasedQrMatrix;
let photo, tall;
beforeAll(async () => {
  photo = framedBanner(await renderBanner("normal"));
  tall = framedBanner(await renderBanner("tall"));
});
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

// Spend the shared matrix allowance on the strongest public QR pattern.
// On an upside-down page the first enumerated orientation can lose the
// seal. A rejected payload must also leave every later hypothesis subject
// to the same allowance.
it.each([true, false])("ranks the upside-down page before its single attempt (accept: %s)", accept => {
  const data = photo.data.slice();
  // Rotate 180 degrees while keeping the four channels of each pixel together.
  new Uint32Array(data.buffer).reverse();
  jsQR.mockImplementation(actualJsQR);
  readErasedQrMatrix.mockImplementation(actualRead);
  const acceptPayload = vi.fn(() => accept), onSeal = vi.fn();
  const found = scanPageAlignedImage({ ...photo, data }, {
    fullPageOnly: true, maxAttempts: 1, acceptPayload, onSeal,
  });
  expect(jsQR).toHaveBeenCalledTimes(1);
  expect(acceptPayload).toHaveBeenCalledWith(bannerReference.seals[0]);
  expect(found.map(item => item.seal)).toEqual(accept ? bannerReference.seals : []);
  expect(onSeal.mock.calls).toEqual(accept ? [[bannerReference.seals[0]]] : []);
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

// Broad graphics can exhaust most parity while leaving blurred glyph edges.
// Try measured mixed correction first, then rank individual bits on covered
// tiles before allowing ranked bytes to return a different codeword.
it.each(["normal", "tall"])("stops at the first real parity recovery on the %s banner", kind => {
  readErasedQrMatrix.mockImplementation(actualRead);
  const onSeal = vi.fn();
  const found = scanPageAlignedImage(kind === "normal" ? photo : tall, {
    fullPageOnly: true, maxAttempts: 1, onSeal,
  });
  expect(found.map(item => item.seal)).toEqual(bannerReference.seals);
  expect(onSeal.mock.calls).toEqual([[bannerReference.seals[0]]]);
  expect(jsQR).toHaveBeenCalledTimes(1);
  const calls = readErasedQrMatrix.mock.calls;
  expect(calls).toHaveLength(kind === "normal" ? 1 : 2);
  expect(calls[0][4]).toMatchObject({ allowSingleBitError: true, allowRankedErasures: false });
  if (kind === "tall") {
    expect(readErasedQrMatrix.mock.results[0].value).toBeNull();
    expect(calls[1][4].rankedOutliers).toBe(true);
    expect(calls[1][4].bitReliability).toEqual(Float32Array.from(calls[0][3], missing => 9 - missing));
  }
});

// Erasures must come from photographed foreground. A saved layout, text
// or claimed content cannot replace measured modules on the way to parity
// recovery. Even one added or missing erasure can leave the final seal intact.
it("passes the measured grid unchanged to parity recovery despite unrelated document metadata", () => {
  const source = { ...photo, data: photo.data.slice(), text: "Fictional archive", layout: { width: 1, height: 1 },
    content: "Fictional 2", unknown: new Uint8Array(1) };
  readErasedQrMatrix.mockImplementation(actualRead);
  const found = scanPageAlignedImage(source, { fullPageOnly: true, maxAttempts: 1 });
  expect(found.map(item => item.seal)).toEqual(bannerReference.seals);
  expect(found[0].code.binaryData).toEqual(createQRedQrData(bannerReference.seals[0]).payloadBytes);
  expect(readErasedQrMatrix).toHaveBeenCalledOnce();
  const [bits, unknown, version, confidence] = readErasedQrMatrix.mock.calls[0];

  // Sample the fixture's single Letter region directly from its pixels,
  // independently of the scanner's candidate selection and decoder handoff.
  const mapping = pageHomography(locatePaper(photo));
  const measured = sampledMatrix({ ...photo, paperAt: paperBrightnessMap(photo, mapping) },
    mapping, pageWatermarkRegions(1)[0], version, () => true);
  expect(measured.unknown).toContain(0);
  expect(measured.unknown).toContain(1);
  expect(unknown).toEqual(measured.unknown);
  expect(confidence).toEqual(measured.confidence);
  expect(bits).toEqual(measured.bits);
});

// An already-examined optical candidate must not hide a different recovery
// on this grid. Substitute only the rejected candidate in this dispatch test.
// The accepted bytes come from real parity correction of the synthetic banner.
// Pass only optical observations and recovery controls, never signed wording.
it.each([1, 2])("continues on the same grid after %i rejected readings", rejected => {
  const previous = sealString(encodeChunk(new Uint8Array(32).fill(9), 0, 2, new Uint8Array(720)));
  const { bytes } = createQRedQrData(previous);
  readErasedQrMatrix.mockImplementation(actualRead);
  for (let i = 0; i < rejected; i++) readErasedQrMatrix.mockReturnValueOnce({ dataCodewords: bytes });
  const acceptPayload = vi.fn(seal => seal !== previous);
  const shouldContinue = () => true, onSeal = vi.fn();
  const found = scanPageAlignedImage(tall, { fullPageOnly: true, maxAttempts: 1,
    acceptPayload, shouldContinue, onSeal });
  expect(jsQR).toHaveBeenCalledTimes(1);
  expect(acceptPayload.mock.calls.flat()).toEqual([...Array(rejected).fill(previous), ...bannerReference.seals]);
  expect(found.map(item => item.seal)).toEqual(bannerReference.seals);
  expect(onSeal.mock.calls).toEqual([[bannerReference.seals[0]]]);
  const calls = readErasedQrMatrix.mock.calls;
  expect(calls).toHaveLength(rejected + 1);
  const [bits, unknown, version, confidence] = calls[0];
  for (const call of calls) {
    expect(call).toHaveLength(5);
    const [grid, erasures, candidateVersion, scores] = call;
    expect(grid).toBe(bits);
    expect(erasures).toBe(unknown);
    expect(candidateVersion).toBe(version);
    expect(scores).toBe(confidence);
  }
  expect(calls[0][4]).toEqual({ allowSingleBitError: true, allowRankedErasures: false, shouldContinue });
  expect(calls[1][4]).toEqual({ bitReliability: expect.any(Float32Array), rankedOutliers: true, shouldContinue });
  if (rejected === 2) expect(calls[2][4]).toEqual({ shouldContinue });
});

it("skips ranked bits without covered tiles and never checkpoints rejected recoveries", () => {
  readErasedQrMatrix.mockImplementation(actualRead);
  const acceptPayload = vi.fn(() => false), onSeal = vi.fn();
  expect(scanPageAlignedImage(photo, { fullPageOnly: true, maxAttempts: 1, acceptPayload, onSeal })).toEqual([]);
  expect(readErasedQrMatrix).toHaveBeenCalledTimes(2);
  expect(readErasedQrMatrix.mock.calls[1][4]).toEqual({ shouldContinue: expect.any(Function) });
  expect(acceptPayload.mock.calls).toEqual([[bannerReference.seals[0]], [bannerReference.seals[0]]]);
  expect(onSeal).not.toHaveBeenCalled();
});

// All retries share the caller's deadline, including the interval between
// rejecting a readable candidate and starting another method on the same grid.
it.each([1, 2])("stops after erasure method %i when the deadline expires", expireAfter => {
  let active = true;
  readErasedQrMatrix.mockImplementation((...args) => {
    const result = actualRead(...args);
    if (expireAfter === 1) active = false;
    return result;
  });
  const acceptPayload = vi.fn(() => { active = false; return false; }), onSeal = vi.fn();
  expect(scanPageAlignedImage(tall, { fullPageOnly: true, maxAttempts: 1,
    shouldContinue: () => active, acceptPayload, onSeal })).toEqual([]);
  expect(readErasedQrMatrix).toHaveBeenCalledTimes(expireAfter);
  expect(acceptPayload).toHaveBeenCalledTimes(expireAfter - 1);
  expect(onSeal).not.toHaveBeenCalled();
});

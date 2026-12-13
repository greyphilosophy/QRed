import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrData } from "../qredQr.js";
import { qrPayloadBytes, sealString, sealSheetString } from "../sealFormat.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { decodePhoto, qrScanAction } from "./decodePhoto.js";
import { decodePhotoWithRecovery } from "./decodePhotoRecovery.js";
import { PHOTO_SCAN_BUDGET_MS } from "./photoScanBudget.js";
import { scanQrImage, scanWatermarkPreview } from "./scanQrImage.js";
import { createPageAlignedScanner, scanPageAlignedImage, scanPageAlignedPreview } from "./pageAlignedScan.js";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import { footerQrRegions, scanFooterSeals } from "./footerSealScan.js";
import { paleWatermarkRegions, scanWatermarkRegions } from "./watermarkRegionScan.js";
import { scanRectifiedSeal, createRectifiedSealScanner, prepareCurvedPageScan } from "./rectifiedSealScan.js";

vi.mock("./scanQrImage.js", () => ({ scanQrImage: vi.fn(), scanWatermarkPreview: vi.fn() }));
vi.mock("./pageAlignedScan.js", () => ({
  createPageAlignedScanner: vi.fn(), scanPageAlignedImage: vi.fn(), scanPageAlignedPreview: vi.fn(),
}));
vi.mock("./photoScanPreparation.js", () => ({ createPhotoScanPreparation: vi.fn() }));
vi.mock("./footerSealScan.js", () => ({ scanFooterSeals: vi.fn(), footerQrRegions: vi.fn(() => []) }));
vi.mock("./watermarkRegionScan.js", () => ({ paleWatermarkRegions: vi.fn(), scanWatermarkRegions: vi.fn() }));
vi.mock("./rectifiedSealScan.js", () => ({
  scanRectifiedSeal: vi.fn(), createRectifiedSealScanner: vi.fn(), prepareCurvedPageScan: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const image = { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4) };
image.data[0] = 1; // Exercise stage scheduling on a nonuniform frame.
let single, multiple;
const scanCurvedPageSeal = vi.fn();
const inspectPageAligned = vi.fn(), inspectPaper = vi.fn(), inspectCurve = vi.fn();
const rectifiedAssessment = vi.fn();
function code(seal) {
  const { payloadBytes, version } = createQRedQrData(seal);
  return { data: "", binaryData: Array.from(payloadBytes), version };
}
beforeAll(async () => {
  const options = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    timestamp: "2026-11-01T12:00:00Z", pageContext: { pageNumber: 1, pageCount: 1 } };
  single = (await createQRedSeals({ ...options, content: "Fast photo recovery" })).seals[0];
  multiple = (await createQRedSeals({ ...options, content: "Four printed watermark chunks. ".repeat(160),
    encodingStrategy: "plaintext", preferFourQrPage: true })).seals;
  expect(multiple).toHaveLength(4);
});
beforeEach(() => {
  inspectPageAligned.mockReset().mockReturnValue({ status: "interrupted", candidateCount: 0 });
  inspectPaper.mockReset().mockReturnValue({ status: "interrupted", reason: "deadline" });
  inspectCurve.mockReset().mockReturnValue({ status: "interrupted", reason: "deadline" });
  rectifiedAssessment.mockReset().mockReturnValue({ status: "untried", reason: "not-started" });
  createPhotoScanPreparation.mockReset().mockImplementation(source => ({ source, paper: inspectPaper, curved: inspectCurve }));
  createPageAlignedScanner.mockReset().mockImplementation(source => ({
    inspect: inspectPageAligned,
    scan: options => (options.deep ? scanPageAlignedImage : scanPageAlignedPreview)(source, options),
  }));
  createRectifiedSealScanner.mockReset().mockImplementation(image => {
    const scan = options => scanRectifiedSeal(image, options);
    scan.assessment = rectifiedAssessment;
    return scan;
  });
  scanFooterSeals.mockReset().mockReturnValue([]);
  footerQrRegions.mockReset().mockReturnValue([]);
  scanWatermarkRegions.mockReset().mockReturnValue([]);
  paleWatermarkRegions.mockReset().mockReturnValue([]);
  scanWatermarkPreview.mockReset().mockReturnValue(null);
  scanPageAlignedImage.mockReset().mockReturnValue([]);
  scanPageAlignedPreview.mockReset().mockReturnValue([]);
  scanRectifiedSeal.mockReset().mockReturnValue(null);
  scanCurvedPageSeal.mockReset().mockReturnValue(null);
  prepareCurvedPageScan.mockReset().mockReturnValue({ preferred: false, scan: scanCurvedPageSeal });
  scanQrImage.mockReset().mockReturnValue(null);
});

it("shares one preparation between compatible readers and creates a fresh one for the next photo", () => {
  decodePhoto(image, { returnPayload: true });
  const preparation = createPhotoScanPreparation.mock.results[0].value;
  expect(createPageAlignedScanner).toHaveBeenCalledWith(image, expect.objectContaining({ preparation }));
  expect(createRectifiedSealScanner).toHaveBeenCalledWith(image, expect.objectContaining({ preparation }));
  expect(prepareCurvedPageScan.mock.calls.every(call => call[3]?.preparation === preparation)).toBe(true);
  expect(scanWatermarkRegions).toHaveBeenCalledWith(image, expect.objectContaining({ preparation }));
  decodePhoto(image, { returnPayload: true });
  expect(createPhotoScanPreparation).toHaveBeenCalledTimes(2);
  expect(createPhotoScanPreparation.mock.results[1].value).not.toBe(preparation);
});

it("continues after a rejected early candidate without restarting preparation or adding it to later chunks", async () => {
  const sealed = await createQRedSeals({ privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Independent original-pixel recovery", encodingStrategy: "plaintext" });
  const bytes = qrPayloadBytes(sealed.seals[0]); bytes[bytes.length - 1] ^= 1;
  const damaged = sealString(bytes), checkpoints = [], stages = [];
  scanPageAlignedPreview.mockReturnValue([{ seal: damaged }]);
  scanRectifiedSeal.mockImplementationOnce(() => {
    expect(createPageAlignedScanner.mock.calls[0][1].acceptPayload(damaged)).toBe(false);
    expect(createPageAlignedScanner.mock.calls[0][1].acceptPayload(single)).toBe(true);
    return { seal: single };
  });
  const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey,
    onProgress: action => checkpoints.push(action), onStage: ({ stage }) => stages.push(stage) });
  expect(result).toEqual({ status: "found", text: single });
  expect(createPhotoScanPreparation).toHaveBeenCalledOnce();
  expect(createPageAlignedScanner).toHaveBeenCalledOnce();
  expect(scanPageAlignedPreview).toHaveBeenCalledOnce();
  expect(stages.filter(stage => stage === "page-aligned-preview")).toHaveLength(1);
  expect(stages.at(-1)).toBe("rectified-fast");
  expect(checkpoints).toEqual([]);
  await expect(verifyQRedSeals([result.text], publicKey)).resolves.toMatchObject({ status: "VALID" });
});

// A declared QRed URL with an invalid body must not reappear via the
// ordinary display-text fallback. Other readable codes remain useful.
it("does not let a malformed QRed URL bypass body validation as ordinary QR text", async () => {
  const sealed = await createQRedSeals({ privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Fictional plain text", encodingStrategy: "plaintext" });
  const bytes = qrPayloadBytes(sealed.seals[0]); bytes[bytes.length - 1] = 255;
  const damaged = sealString(bytes), invalid = { data: damaged };
  expect(qrScanAction(image.data, image.width, image.height, invalid, { returnPayload: true })).toEqual({ status: "continue" });
  expect(qrScanAction(image.data, image.width, image.height, { data: "An ordinary QR message" }, { returnPayload: true }))
    .toEqual({ status: "found", text: "An ordinary QR message" });
  scanQrImage.mockReturnValue(invalid);
  scanWatermarkPreview.mockReturnValue(invalid);
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [single] });
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
});

it.each([true, false])("filters damaged seal URLs from mixed frames (sealOnly=%s)", sealOnly => {
  const valid = { data: single };
  const ordinary = { data: "Fictional archive shelf" };
  const invalid = { data: "https://qred.org/#QRED3:!" };
  const frame = { codes: [invalid, ordinary, { data: "QRED.ORG" }, valid] };
  scanQrImage.mockReturnValueOnce(sealOnly ? frame : null).mockReturnValueOnce(frame);
  expect(decodePhoto(image, { returnPayload: true, sealOnly }))
    .toEqual({ status: "found-multiple", texts: [ordinary.data, single] });
  expect(scanQrImage).toHaveBeenCalledTimes(sealOnly ? 1 : 2);
});

it("asks for one credential when a frame has competing candidates and keeps QRed collections separate", () => {
  const first = { data: "VC1-R0OR  ABC " }, second = { data: "VC1-R0OR  DEF " };
  const scan = (...codes) => {
    scanQrImage.mockReturnValueOnce({ codes });
    return decodePhoto(image, { returnPayload: true, sealOnly: true });
  };
  expect(scan(first, second)).toMatchObject({ status: "feedback", message: expect.stringContaining("Multiple credentials") });
  expect(scan(first, first)).toEqual({ status: "found", text: first.data });
  expect(scan(first, code(single))).toEqual({ status: "found-multiple", texts: [single] });
  const nativeFragment = "VC1-R0OR" + single.slice(single.indexOf("#"));
  expect(scan({ data: nativeFragment })).toEqual({ status: "found-multiple", texts: [nativeFragment] });
});

it("retains the native watermark when there is also a conventional credential QR", () => {
  footerQrRegions.mockReturnValue([{ x: 10, y: 20, width: 64, height: 64 }]);
  scanFooterSeals.mockImplementationOnce((_image, { onCredential }) => { onCredential("VC1-R0OR  ABC "); return []; });
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 1, bestScore: .96 });
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [single] });
});

it("resumes later stages after rejecting a complete original from the late footer pass", async () => {
  const sealed = await createQRedSeals({ privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Fictional late footer", encodingStrategy: "plaintext" });
  const bytes = qrPayloadBytes(sealed.seals[0]); bytes[bytes.length - 1] ^= 1;
  scanFooterSeals.mockReturnValue([code(sealString(bytes))]);
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey });
  expect(result).toEqual({ status: "found-multiple", texts: [single] });
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
  expect(createPhotoScanPreparation).toHaveBeenCalledOnce();
});

it("keeps wider recovery reachable when early evidence gathering is interrupted", async () => {
  inspectPageAligned.mockReturnValue({ status: "interrupted", candidateCount: 0 });
  scanRectifiedSeal.mockReturnValueOnce(null).mockReturnValueOnce({ seal: single });
  const result = decodePhoto(image, { returnPayload: true });
  expect(result).toEqual({ status: "found", text: single });
  expect(scanPageAlignedPreview).toHaveBeenCalledOnce();
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(2);
  await expect(verifyQRedSeals([result.text], publicKey)).resolves.toMatchObject({ status: "VALID" });
});

it("resumes the direct-position read after inspection exhausts its allowance and completes retained chunks", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const onProgress = vi.fn(), stages = [];
  footerQrRegions.mockReturnValue([{ x: 20, y: 140, width: 180, height: 80 }]);
  scanFooterSeals.mockImplementationOnce((_image, { onSeal }) => {
    onSeal(multiple[0]);
    return [code(multiple[0])];
  });
  inspectPageAligned.mockImplementation(({ shouldContinue }) => {
    expect(shouldContinue()).toBe(true);
    now = 400;
    expect(shouldContinue()).toBe(false);
    return { status: "interrupted", candidateCount: 0 };
  });
  scanRectifiedSeal.mockImplementationOnce(() => {
    // Inspection used the entire first direct-read allowance. Do not mark
    // a read attempted when its callback would already refuse all work.
    expect(scanPageAlignedPreview).not.toHaveBeenCalled();
    return null;
  });
  scanPageAlignedPreview.mockImplementation((_image, { shouldContinue, onSeal }) => {
    expect(shouldContinue()).toBe(true);
    expect(scanRectifiedSeal).toHaveBeenCalledOnce();
    expect(scanCurvedPageSeal).toHaveBeenCalledOnce();
    expect(onProgress).toHaveBeenCalledWith({ status: "found-multiple", texts: [multiple[0]] });
    for (const seal of multiple.slice(1)) onSeal(seal);
    return multiple.slice(1).map(seal => ({ seal }));
  });
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 8000, onProgress,
    onStage: ({ stage }) => stages.push(stage) }))
    .toEqual({ status: "found-multiple", texts: multiple });
  expect(scanPageAlignedPreview).toHaveBeenCalledOnce();
  expect(stages.at(-1)).toBe("page-aligned-preview");
  expect(stages).not.toContain("rectified-wide");
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect(onProgress.mock.calls.map(([action]) => action.texts.length)).toEqual([1, 2, 3, 4]);
});

it.each(["watermark-regions", "curved-page", "ordinary-qr"])(
  "skips expired fast alignment after promoted %s work and retains the wider read", promotedStage => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 0, bestScore: 0 });
    const consumeAllowance = ({ shouldContinue }) => {
      expect(shouldContinue()).toBe(true);
      now = 4500;
      expect(shouldContinue()).toBe(false);
    };
    if (promotedStage === "watermark-regions") {
      paleWatermarkRegions.mockReturnValue([{ x: 30, y: 40, width: 160, height: 160 }]);
      scanWatermarkRegions.mockImplementationOnce((_image, options) => { consumeAllowance(options); return []; });
    } else if (promotedStage === "curved-page") {
      prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
      scanCurvedPageSeal.mockImplementationOnce(options => { consumeAllowance(options); return null; });
    } else {
      inspectPageAligned.mockReturnValue({ status: "unavailable", candidateCount: 0 });
      scanQrImage.mockImplementationOnce((_data, _width, _height, options) => { consumeAllowance(options); return null; });
    }
    scanRectifiedSeal.mockImplementation((_image, { searchRadius, shouldContinue }) => {
      expect(searchRadius).toBeUndefined();
      expect(shouldContinue()).toBe(true);
      return { seal: single };
    });
    const stages = [], decisions = [];
    expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 8000,
      onStage: ({ stage }) => stages.push(stage), onDecision: decision => decisions.push(decision) }))
      .toEqual({ status: "found", text: single });
    expect(stages).toContain(promotedStage);
    expect(stages).not.toContain("rectified-fast");
    expect(decisions.some(decision => decision.stage === "rectified-fast")).toBe(false);
    expect(stages.at(-1)).toBe("rectified-wide");
    expect(scanRectifiedSeal).toHaveBeenCalledOnce();
  });

it.each([
  { status: "ready", candidateCount: 0, bestScore: 0 },
  { status: "ready", candidateCount: 1, bestScore: .6 },
])("defers uncertain page evidence without removing the direct-position fallback (%j)", observation => {
  inspectPageAligned.mockReturnValue(observation);
  scanPageAlignedPreview.mockReturnValue([{ seal: single }]);
  const stages = [];
  expect(decodePhoto(image, { returnPayload: true, onStage: ({ stage }) => stages.push(stage) }))
    .toEqual({ status: "found", text: single });
  expect(stages.indexOf("page-aligned-preview")).toBeGreaterThan(stages.indexOf("rectified-fast"));
  expect(stages.indexOf("page-aligned-preview")).toBeGreaterThan(stages.indexOf("watermark-regions"));
  expect(scanPageAlignedPreview).toHaveBeenCalledOnce();
  expect(scanRectifiedSeal).toHaveBeenCalledOnce();
});

// Weak full-page evidence defers the direct read. Its short allowance must
// still leave time for deep recovery of a four-part page.
it.each([
  [8000, 1000, 1400],  // Fraction of the overall budget.
  [60000, 1000, 2500], // Absolute preview cap.
  [8000, 7800, 8000],  // Overall deadline arrives first.
])("bounds a deferred weak-grid preview within %i ms starting at %i ms", (budget, start, end) => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 1, bestScore: .84 });
  scanCurvedPageSeal.mockImplementationOnce(() => {
    now = start;
    return null;
  });
  scanPageAlignedPreview.mockImplementation((_image, { shouldContinue }) => {
    expect(scanRectifiedSeal).toHaveBeenCalledOnce();
    expect(shouldContinue()).toBe(true);
    expect(now).toBe(start);
    now = end - 1;
    expect(shouldContinue()).toBe(true);
    now = end;
    expect(shouldContinue()).toBe(false);
    return [];
  });
  scanPageAlignedImage.mockImplementation((_image, { deep, shouldContinue }) => {
    expect(deep).toBe(true);
    expect(shouldContinue()).toBe(true);
    return multiple.map(seal => ({ seal }));
  });
  const result = decodePhoto(image, { returnPayload: true, maxDurationMs: budget });
  if (end < budget) expect(result).toEqual({ status: "found-multiple", texts: multiple });
  else expect(result.status).toBe("feedback");
  expect(scanPageAlignedPreview).toHaveBeenCalledOnce();
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(end < budget ? 1 : 0);
});

it("uses strong page-pattern evidence for a direct read before inspecting other layouts", () => {
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 1, bestScore: .92, bestVersion: 31 });
  scanPageAlignedPreview.mockReturnValue([{ seal: single }]);
  const decisions = [];
  vi.spyOn(performance, "now").mockReturnValue(1000);
  expect(decodePhoto(image, { returnPayload: true, onDecision: decision => decisions.push(decision) }))
    .toEqual({ status: "found", text: single });
  expect(decisions).toEqual([
    { stage: "page-aligned-preview", decision: "promising", reason: "page-patterns", elapsedMs: 0 },
    { stage: "page-aligned-preview", decision: "recovered", reason: "recovered", elapsedMs: 0 },
  ]);
  expect(inspectPaper).not.toHaveBeenCalled();
  expect(prepareCurvedPageScan).not.toHaveBeenCalled();
  expect(paleWatermarkRegions).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
});

// Strong full-page patterns justify trying alignment after a direct miss.
// Early compact discovery can preempt that attempt, but deferral must still
// let the regional reader discover patches if alignment misses too.
it.each([true, false])("defers compact discovery after a promising direct miss (alignment succeeds: %s)", async aligned => {
  vi.spyOn(performance, "now").mockReturnValue(0);
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 1, bestScore: .85 });
  paleWatermarkRegions.mockReturnValue([{ x: 30, y: 40, width: 160, height: 160 }]);
  if (aligned) scanRectifiedSeal.mockReturnValueOnce({ seal: single });
  scanWatermarkRegions.mockReturnValue([{ seal: single }]);

  const result = decodePhoto(image, { returnPayload: true });
  expect(result).toEqual({ status: "found", text: single });
  expect(scanPageAlignedPreview).toHaveBeenCalledOnce();
  expect(scanPageAlignedPreview).toHaveBeenCalledBefore(scanRectifiedSeal);
  expect(scanRectifiedSeal).toHaveBeenCalledOnce();
  expect(scanRectifiedSeal).toHaveBeenCalledWith(image, expect.objectContaining({ searchRadius: 12 }));
  expect(paleWatermarkRegions).not.toHaveBeenCalled();
  if (aligned) expect(scanWatermarkRegions).not.toHaveBeenCalled();
  else {
    expect(scanWatermarkRegions).toHaveBeenCalledOnce();
    expect(scanRectifiedSeal).toHaveBeenCalledBefore(scanWatermarkRegions);
    expect(scanWatermarkRegions.mock.calls[0][1]).not.toHaveProperty("regions");
  }
  await expect(verifyQRedSeals([result.text], publicKey)).resolves.toMatchObject({ status: "VALID" });
});

// A chunk already read from a dark crop changes the priority. Deferring
// discovery here would discard the chance to reuse measured patches when
// searching for the remaining chunks ahead of other layout guesses.
it("measures and reuses compact regions first despite strong page patterns when a footer chunk survives", async () => {
  vi.spyOn(performance, "now").mockReturnValue(0);
  footerQrRegions.mockReturnValue([{ x: 10, y: 170, width: 60, height: 60 }]);
  scanFooterSeals.mockReturnValueOnce([code(multiple[0])]);
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 1, bestScore: .85 });
  prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
  const patches = [{ x: 30, y: 40, width: 160, height: 160 }];
  paleWatermarkRegions.mockReturnValue(patches);
  scanWatermarkRegions.mockReturnValue(multiple.slice(1).map(seal => ({ seal })));
  const onProgress = vi.fn();

  const result = decodePhoto(image, { returnPayload: true, onProgress });
  expect(onProgress.mock.calls[0][0]).toEqual({ status: "found-multiple", texts: [multiple[0]] });
  expect(scanFooterSeals).toHaveBeenCalledBefore(scanPageAlignedPreview);
  expect(scanPageAlignedPreview).toHaveBeenCalledBefore(paleWatermarkRegions);
  expect(paleWatermarkRegions).toHaveBeenCalledOnce();
  expect(paleWatermarkRegions).toHaveBeenCalledBefore(scanWatermarkRegions);
  expect(scanWatermarkRegions).toHaveBeenCalledOnce();
  expect(scanWatermarkRegions.mock.calls[0][1].regions).toBe(patches);
  expect(scanCurvedPageSeal).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(result).toEqual({ status: "found-multiple", texts: multiple });
  await expect(verifyQRedSeals(result.texts, publicKey)).resolves.toMatchObject({ status: "VALID" });
});

it("prioritizes a measured compact region before whole-page alignment and still authenticates its bytes", async () => {
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 0, bestScore: 0 });
  paleWatermarkRegions.mockReturnValue([{ x: 30, y: 40, width: 160, height: 160 }]);
  scanWatermarkRegions.mockReturnValue([{ seal: single }]);
  const stages = [];
  const result = decodePhoto(image, { returnPayload: true, onStage: ({ stage }) => stages.push(stage) });
  expect(result).toEqual({ status: "found", text: single });
  expect(stages).toContain("watermark-regions");
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
  await expect(verifyQRedSeals([result.text], publicKey)).resolves.toMatchObject({ status: "VALID" });
  await expect(verifyQRedSeals([result.text], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
    .resolves.toMatchObject({ status: "INVALID" });
});

// Retry an interrupted promoted scan in its later slot. Repeating a
// completed miss with identical settings spends time needed for wider
// or deeper recovery. The same rule applies to the curved reader below.
it("does not repeat a completed promoted region miss and keeps the deeper page fallback", () => {
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 0, bestScore: 0 });
  paleWatermarkRegions.mockReturnValue([{ x: 30, y: 40, width: 160, height: 160 }]);
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [single] });
  expect(scanWatermarkRegions).toHaveBeenCalledOnce();
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
});

it("retries an interrupted promoted region pass and retains the chunk it already checkpointed", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 0, bestScore: 0 });
  paleWatermarkRegions.mockReturnValue([{ x: 30, y: 40, width: 160, height: 160 }]);
  scanWatermarkRegions.mockImplementationOnce((_image, { shouldContinue, onSeal }) => {
    expect(shouldContinue()).toBe(true);
    onSeal(multiple[0]);
    now = PHOTO_SCAN_BUDGET_MS / 4;
    expect(shouldContinue()).toBe(false);
    return [{ seal: multiple[0] }];
  }).mockImplementationOnce((_image, { shouldContinue, onSeal }) => {
    expect(shouldContinue()).toBe(true);
    for (const seal of multiple.slice(1)) onSeal(seal);
    return multiple.slice(1).map(seal => ({ seal }));
  });
  const onProgress = vi.fn();
  expect(decodePhoto(image, { returnPayload: true, onProgress }))
    .toEqual({ status: "found-multiple", texts: multiple });
  expect(scanWatermarkRegions).toHaveBeenCalledTimes(2);
  expect(onProgress.mock.calls[0][0]).toEqual({ status: "found-multiple", texts: [multiple[0]] });
  expect(onProgress).toHaveBeenCalledTimes(4);
});

// An interrupted discovery must leave the reader free to search again.
// Passing an empty list would mark the search complete and suppress recovery.
it.each([false, true])("only reuses an empty compact-region discovery if it completed (interrupted: %s)", interrupted => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  paleWatermarkRegions.mockImplementation((_image, { shouldContinue }) => {
    expect(shouldContinue()).toBe(true);
    if (interrupted) now = 200;
    expect(shouldContinue()).toBe(!interrupted);
    return [];
  });
  scanWatermarkRegions.mockImplementation((_image, options) => {
    expect(options.shouldContinue()).toBe(true);
    if (interrupted) expect(options).not.toHaveProperty("regions");
    else expect(options.regions).toEqual([]);
    return [{ seal: single }];
  });
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 8000 }))
    .toEqual({ status: "found", text: single });
  expect(scanWatermarkRegions).toHaveBeenCalledOnce();
  expect(paleWatermarkRegions).toHaveBeenCalledOnce();
});

it("keeps conventional recovery available when a page-dependent candidate is unavailable", () => {
  inspectPaper.mockReturnValue({ status: "unavailable", reason: "no-page" });
  inspectPageAligned.mockReturnValue({ status: "unavailable", candidateCount: 0 });
  scanQrImage.mockReturnValueOnce(code(single));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found", text: single });
  expect(scanQrImage).toHaveBeenCalledOnce();
});

it("keeps deep page recovery after unavailable early geometry and an ordinary-code miss", () => {
  inspectPaper.mockReturnValue({ status: "unavailable", reason: "no-page" });
  inspectPageAligned.mockReturnValue({ status: "unavailable", candidateCount: 0 });
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [single] });
  expect(scanQrImage).toHaveBeenCalledOnce();
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
});

// A complete original from the measured crop needs no further watermark
// search. The verifier must still authenticate the recovered bytes.
it("returns a complete preflight footer without spending effort on watermark evidence", async () => {
  footerQrRegions.mockReturnValue([{ x: 20, y: 140, width: 180, height: 80 }]);
  scanFooterSeals.mockImplementation((_image, { onSeal }) => {
    onSeal(single);
    return [code(single)];
  });
  const stages = [];
  const result = decodePhoto(image, { returnPayload: true, onStage: ({ stage }) => stages.push(stage) });
  const seals = result.texts ?? [result.text];
  expect(seals).toEqual([single]);
  expect(stages).toEqual(["footer"]);
  expect(inspectPageAligned).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
  await expect(verifyQRedSeals(seals, publicKey)).resolves.toMatchObject({ status: "VALID" });
});

it("promotes a preferred measured curve before straight alignment when direct-grid evidence is weak", () => {
  inspectPageAligned.mockReturnValue({ status: "ready", candidateCount: 0, bestScore: 0 });
  prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
  scanCurvedPageSeal.mockReturnValue({ seal: single });
  const stages = [];
  expect(decodePhoto(image, { returnPayload: true, onStage: ({ stage }) => stages.push(stage) }))
    .toEqual({ status: "found", text: single });
  expect(stages).toContain("curved-page");
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
});

// An interrupted inspection can still use the early probe while time remains.
it("returns a complete seal from its predictable page position before wider searches, with normal authentication", async () => {
  scanPageAlignedPreview.mockReturnValue([{ seal: single }]);
  const stages = [];
  const action = decodePhoto(image, { returnPayload: true, onStage: ({ stage }) => stages.push(stage) });
  expect(action).toEqual({ status: "found", text: single });
  expect(stages).toEqual(["scan-evidence", "page-aligned-preview"]);
  expect(scanPageAlignedPreview).toHaveBeenCalledWith(image, expect.objectContaining({
    shouldContinue: expect.any(Function), onSeal: expect.any(Function),
  }));
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect((await verifyQRedSeals([action.text], publicKey)).status).toBe("VALID");
  expect((await verifyQRedSeals([action.text], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI")).status).toBe("INVALID");
});

it.each([[60_000, 1500], [8000, 400]])(
  "bounds a predictable-position miss and leaves footer and wider recovery time (%i ms overall)",
  (maxDurationMs, previewEnd) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    scanPageAlignedPreview.mockImplementation((_image, { shouldContinue }) => {
      expect(shouldContinue()).toBe(true);
      now = previewEnd - 1;
      expect(shouldContinue()).toBe(true);
      now = previewEnd;
      expect(shouldContinue()).toBe(false);
      return [];
    });
    scanFooterSeals.mockImplementation((_image, { shouldContinue }) => {
      expect(shouldContinue()).toBe(true);
      return [];
    });
    scanRectifiedSeal.mockReturnValueOnce(null).mockImplementationOnce((_image, { shouldContinue }) => {
      expect(shouldContinue()).toBe(true);
      return { seal: single };
    });
    expect(decodePhoto(image, { returnPayload: true, maxDurationMs })).toEqual({ status: "found", text: single });
    expect(scanFooterSeals).toHaveBeenCalledOnce();
    expect(scanRectifiedSeal).toHaveBeenCalledTimes(2);
  });

it("does not extend the overall deadline when the predictable-position pass starts late", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  footerQrRegions.mockImplementation(() => { now = 7900; return []; });
  scanPageAlignedPreview.mockImplementation((_image, { shouldContinue, onSeal }) => {
    expect(shouldContinue()).toBe(true);
    onSeal(multiple[0]);
    now = 7999;
    expect(shouldContinue()).toBe(true);
    now = 8000;
    expect(shouldContinue()).toBe(false);
    return [{ seal: multiple[0] }];
  });
  const onProgress = vi.fn(), stages = [];
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 8000, onProgress,
    onStage: ({ stage }) => stages.push(stage) })).toEqual({ status: "found-multiple", texts: [multiple[0]] });
  expect(onProgress).toHaveBeenCalledOnce();
  expect(onProgress).toHaveBeenCalledWith({ status: "found-multiple", texts: [multiple[0]] });
  expect(stages).toEqual(["scan-evidence", "page-aligned-preview"]);
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
});

it("continues collection after a duplicate or incomplete predictable-position result", () => {
  const onProgress = vi.fn();
  scanPageAlignedPreview.mockImplementation((_image, { onSeal }) => {
    onSeal(multiple[0]);
    onSeal(multiple[0]);
    return [{ seal: multiple[0] }, { seal: multiple[0] }];
  });
  scanWatermarkRegions.mockImplementation((_image, { onSeal }) => {
    expect(onProgress).toHaveBeenCalledOnce();
    expect(onProgress).toHaveBeenCalledWith({ status: "found-multiple", texts: [multiple[0]] });
    for (const seal of multiple) onSeal(seal);
    return multiple.map(seal => ({ seal }));
  });
  expect(decodePhoto(image, { returnPayload: true, onProgress }))
    .toEqual({ status: "found-multiple", texts: multiple });
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanWatermarkRegions).toHaveBeenCalledOnce();
  expect(onProgress).toHaveBeenCalledTimes(4);
  expect(onProgress.mock.calls[0][0].texts).toEqual([multiple[0]]);
});

it("returns a complete original collection from the predictable-position pass", () => {
  scanPageAlignedPreview.mockReturnValue(multiple.map(seal => ({ seal })));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: multiple });
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanWatermarkRegions).not.toHaveBeenCalled();
});

// A later complete seal must not discard another record's collected
// chunks, including a sheet whose other pages still need to be read.
it.each(["rectified-fast", "curved-page", "watermark-preview", "ordinary-qr", "rectified-wide"])(
  "retains the preview chunk and finishes its collection after %s finds an unrelated complete seal", stage => {
    scanPageAlignedPreview.mockReturnValue([{ seal: multiple[0] }]);
    if (stage === "rectified-fast") scanRectifiedSeal.mockReturnValueOnce({ seal: single });
    if (stage === "curved-page") {
      prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
      scanCurvedPageSeal.mockReturnValue({ seal: single });
    }
    if (stage === "watermark-preview") scanWatermarkPreview.mockReturnValue(code(single));
    if (stage === "ordinary-qr") scanQrImage.mockReturnValueOnce(code(single));
    if (stage === "rectified-wide") scanRectifiedSeal.mockReturnValueOnce(null).mockReturnValueOnce({ seal: single });
    scanPageAlignedImage.mockReturnValue(multiple.slice(1).map(seal => ({ seal })));
    const onProgress = vi.fn();
    const result = decodePhoto(image, { returnPayload: true, onProgress });
    expect(result.status).toBe("found-multiple");
    expect(result.texts.sort()).toEqual([...multiple, single].sort());
    expect(onProgress).toHaveBeenCalledWith({ status: "found-multiple", texts: [multiple[0], single] });
    expect(scanPageAlignedImage).toHaveBeenCalledOnce();
  });

it("continues collecting preview sheet seals after finding an unrelated complete original", () => {
  const first = sealSheetString(multiple[0]), second = sealSheetString(multiple[1]);
  scanPageAlignedPreview.mockReturnValue([{ seal: first }]);
  scanRectifiedSeal.mockReturnValueOnce({ seal: single });
  scanFooterSeals.mockReturnValue([code(second)]);
  expect(decodePhoto(image, { returnPayload: true }))
    .toEqual({ status: "found-multiple", texts: [first, single, second] });
  expect(scanRectifiedSeal).toHaveBeenCalledOnce();
  expect(scanFooterSeals).toHaveBeenCalledOnce();
});

it("keeps close-up seal mode on its direct ordinary-QR route", () => {
  scanQrImage.mockReturnValue(code(single));
  const stages = [];
  expect(decodePhoto(image, { returnPayload: true, sealOnly: true,
    onStage: ({ stage }) => stages.push(stage) })).toEqual({ status: "found", text: single });
  expect(stages).toEqual(["ordinary-qr"]);
  expect(scanPageAlignedPreview).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
});

it("returns a curved-page seal before entering the wider and general searches", async () => {
  scanCurvedPageSeal.mockReturnValue({ seal: single });
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found", text: single });
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(1);
  expect(scanQrImage).toHaveBeenCalledTimes(1);
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  await expect(verifyQRedSeals([single], publicKey)).resolves.toMatchObject({ signature_valid: true });
});

it("ends the curved-page pass in time for other recovery methods", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanCurvedPageSeal.mockImplementation(({ shouldContinue }) => {
    expect(shouldContinue()).toBe(true);
    now = 100;
    expect(shouldContinue()).toBe(false);
    return null;
  });
  decodePhoto(image, { returnPayload: true, maxDurationMs: 300 });
  expect(scanCurvedPageSeal).toHaveBeenCalledOnce();
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
});

it("tries a visibly different paper outline before the ordinary searches", () => {
  prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
  scanCurvedPageSeal.mockReturnValue({ seal: single });
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found", text: single });
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
});

it("does not repeat a completed promoted curved miss and still searches other layouts", () => {
  prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  expect(decodePhoto(image, { returnPayload: true }))
    .toEqual({ status: "found-multiple", texts: [single] });
  expect(scanCurvedPageSeal).toHaveBeenCalledOnce();
  expect(scanFooterSeals).toHaveBeenCalledOnce();
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
});

it("caps a promoted curved pass and retries an interrupted pass after other layouts", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
  scanCurvedPageSeal.mockImplementationOnce(({ shouldContinue }) => {
    now = 49;
    expect(shouldContinue()).toBe(true);
    now = 50;
    expect(shouldContinue()).toBe(false);
    return null;
  }).mockImplementationOnce(({ shouldContinue }) => {
    expect(scanFooterSeals).toHaveBeenCalledOnce();
    expect(shouldContinue()).toBe(true);
    return { seal: single };
  });
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 300 }))
    .toEqual({ status: "found", text: single });
  expect(scanCurvedPageSeal).toHaveBeenCalledTimes(2);
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
});

// Only a complete single-code preview can skip the expensive search.
// Navigation links and ordinary QR text must not hide a watermark, and
// one chunk must not stop four-code recovery. The verifier still has
// to authenticate the recovered bytes.
it("returns a complete preview seal after a quick page miss and still requires signature verification", async () => {
  scanWatermarkPreview.mockReturnValue(code(single));
  const action = decodePhoto(image, { returnPayload: true });
  expect(action).toEqual({ status: "found", text: single });
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(1);
  expect(scanRectifiedSeal.mock.invocationCallOrder[0]).toBeLessThan(scanWatermarkPreview.mock.invocationCallOrder[0]);
  expect((await verifyQRedSeals([action.text], publicKey)).status).toBe("VALID");
  expect((await verifyQRedSeals([action.text], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI")).status).toBe("INVALID");
});

it.each(["HTTPS://QRED.ORG", "https://example.test"])("continues watermark recovery after a preview reads %s", data => {
  scanWatermarkPreview.mockReturnValue({ data });
  scanPageAlignedImage.mockReturnValue([{ seal: single }]);
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [single] });
  expect(scanPageAlignedImage).toHaveBeenCalledWith(image, expect.objectContaining({
    deep: true, shouldContinue: expect.any(Function), onSeal: expect.any(Function),
  }));
});

it("collects all four chunks even when the preview has already read one", () => {
  scanWatermarkPreview.mockReturnValue(code(multiple[2]));
  scanPageAlignedImage.mockReturnValue(multiple.map(seal => ({ seal })));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: multiple });
});

it("keeps original-resolution alignment and legacy recovery after a preview miss", () => {
  scanQrImage.mockReturnValueOnce(null).mockReturnValue(code(single));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found", text: single });
  expect(scanPageAlignedImage.mock.calls[0][0]).toBe(image);
  expect(scanQrImage).toHaveBeenCalledWith(image.data, image.width, image.height,
    { shouldContinue: expect.any(Function) });
});

it("recovers a complete ordinary footer seal before exhaustive alignment", async () => {
  scanQrImage.mockReturnValue(code(single));
  const action = decodePhoto(image, { returnPayload: true });
  expect(action).toEqual({ status: "found", text: single });
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect(scanQrImage).toHaveBeenCalledTimes(1);
  expect(scanQrImage).toHaveBeenCalledWith(image.data, image.width, image.height,
    { tryRescaling: false, tryWatermark: false, maxAttempts: 2, maxScanPixels: 1_500_000, fastResize: true,
      shouldContinue: expect.any(Function), onCredential: expect.any(Function) });
  expect((await verifyQRedSeals([action.text], publicKey)).status).toBe("VALID");
});

it("does not let a single footer chunk skip collection of the remaining chunks", () => {
  scanQrImage.mockReturnValue(code(multiple[0]));
  scanPageAlignedImage.mockReturnValue(multiple.map(seal => ({ seal })));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: multiple });
});

it("recovers a seal from measured QR corners even when the read takes nine seconds", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanRectifiedSeal.mockImplementation((_image, { shouldContinue }) => {
    now = 9000;
    return shouldContinue() ? { seal: single } : null;
  });
  const action = decodePhoto(image, { returnPayload: true });
  expect(action).toEqual({ status: "found", text: single });
  expect(scanQrImage).not.toHaveBeenCalled();
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).toHaveBeenCalledWith(image, {
    searchRadius: 12, shouldContinue: expect.any(Function),
  });
  expect((await verifyQRedSeals([action.text], publicKey)).status).toBe("VALID");
  expect((await verifyQRedSeals([action.text], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI")).status).toBe("INVALID");
});

it("reserves time for a footer seal after the local alignment deadline", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanRectifiedSeal.mockImplementation((_image, { shouldContinue }) => {
    expect(shouldContinue()).toBe(true);
    now = PHOTO_SCAN_BUDGET_MS / 2 + 1;
    expect(shouldContinue()).toBe(false);
    return null;
  });
  scanQrImage.mockReturnValue(code(single));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found", text: single });
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(1);
  expect(scanWatermarkPreview).toHaveBeenCalledTimes(1);
});

it("keeps the wider alignment search after quick, preview and footer misses", async () => {
  const mapping = (u, v) => ({ x: u * image.width, y: v * image.height });
  createRectifiedSealScanner.mockImplementationOnce((source, { onMapping }) => options => {
    onMapping(mapping);
    return scanRectifiedSeal(source, options);
  });
  scanRectifiedSeal.mockReturnValueOnce(null).mockReturnValueOnce({ seal: single });
  const action = decodePhoto(image, { returnPayload: true });
  expect(action).toEqual({ status: "found", text: single });
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(2);
  expect(createRectifiedSealScanner).toHaveBeenCalledTimes(1);
  const preparation = createPhotoScanPreparation.mock.results[0].value;
  expect(prepareCurvedPageScan).toHaveBeenCalledWith(image, undefined, expect.any(Function), { preparation });
  expect(scanWatermarkRegions).toHaveBeenCalledWith(image, expect.objectContaining({ pageMapping: mapping, preparation }));
  expect(scanRectifiedSeal).toHaveBeenLastCalledWith(image, { shouldContinue: expect.any(Function) });
  expect(scanQrImage.mock.invocationCallOrder[0]).toBeLessThan(scanRectifiedSeal.mock.invocationCallOrder[1]);
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect((await verifyQRedSeals([action.text], publicKey)).status).toBe("VALID");
});

it("never shares rectified preparation between separate photo requests", () => {
  decodePhoto(image, { returnPayload: true });
  decodePhoto(image, { returnPayload: true });
  expect(createRectifiedSealScanner).toHaveBeenCalledTimes(2);
});

// Stop between attempts at the photo deadline, but preserve a chunk
// already decoded by the last attempt, even at the exact time boundary.
it.each([99, 100])("checks the 100 ms photo budget after a %i ms preview", elapsed => {
  let now = 500;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanPageAlignedPreview.mockImplementation(() => {
    now += elapsed;
    return [{ seal: multiple[0] }];
  });
  const onProgress = vi.fn(), onStage = vi.fn();
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 100, onProgress, onStage }))
    .toEqual({ status: "found-multiple", texts: [multiple[0]] });
  expect(onProgress.mock.calls).toEqual([[{ status: "found-multiple", texts: [multiple[0]] }]]);
  const stages = onStage.mock.calls.map(([event]) => event);
  expect(stages.slice(0, 2)).toEqual([
    { stage: "scan-evidence", elapsedMs: 0 }, { stage: "page-aligned-preview", elapsedMs: 0 },
  ]);
  if (elapsed === 100) {
    expect(stages).toHaveLength(2);
    expect(scanPageAlignedImage).not.toHaveBeenCalled();
  } else {
    expect(stages[2]).toEqual({ stage: "scan-evidence", elapsedMs: 99 });
    expect(scanPageAlignedImage).toHaveBeenCalledOnce();
  }
});

it.each(["page-preview", "local", "preview", "wide", "footer"])("stops at the shared deadline and retains a chunk from %s", stage => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const expired = value => { now = PHOTO_SCAN_BUDGET_MS + 1; return value; };
  if (stage === "page-preview") scanPageAlignedPreview.mockImplementation(() => expired([{ seal: multiple[1] }]));
  if (stage === "local") scanRectifiedSeal.mockImplementation(() => expired({ seal: multiple[1] }));
  if (stage === "preview") scanWatermarkPreview.mockImplementation(() => expired(code(multiple[1])));
  if (stage === "footer") scanFooterSeals.mockImplementation(() => expired([code(multiple[1])]));
  if (stage === "wide") scanRectifiedSeal.mockReturnValueOnce(null)
    .mockImplementationOnce(() => expired({ seal: multiple[1] }));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [multiple[1]] });
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(stage === "page-preview" ? 0 : stage === "wide" ? 2 : 1);
  expect(scanQrImage).toHaveBeenCalledTimes(["wide", "footer"].includes(stage) ? 1 : 0);
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
});

it("returns retake guidance when the deadline expires without a payload", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanRectifiedSeal.mockImplementation(() => { now = PHOTO_SCAN_BUDGET_MS + 1; return null; });
  expect(decodePhoto(image, { returnPayload: true })).toMatchObject({ status: "feedback" });
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
  expect(scanQrImage).not.toHaveBeenCalled();
});

it("returns a complete isolated footer group for normal signature verification", async () => {
  scanFooterSeals.mockReturnValue(multiple.map(code));
  const action = decodePhoto(image, { returnPayload: true });
  expect(action).toEqual({ status: "found-multiple", texts: multiple });
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect((await verifyQRedSeals(action.texts, publicKey)).status).toBe("VALID");
  expect((await verifyQRedSeals(action.texts, "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI")).status).toBe("INVALID");
});

it("does not stop on incomplete or duplicated isolated footer chunks", () => {
  scanFooterSeals.mockReturnValue([code(multiple[0]), code(multiple[0])]);
  scanPageAlignedImage.mockReturnValue(multiple.map(seal => ({ seal })));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: multiple });
  expect(scanPageAlignedImage).toHaveBeenCalled();
});

it("continues searching when an unrelated complete footer accompanies an incomplete group", () => {
  scanFooterSeals.mockReturnValue([code(single), code(multiple[0])]);
  scanPageAlignedImage.mockReturnValue(multiple.map(seal => ({ seal })));
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [...multiple, single] });
  expect(scanPageAlignedImage).toHaveBeenCalled();
});

it("checkpoints only newly decoded chunks before slower fallback work", async () => {
  const onProgress = vi.fn();
  scanRectifiedSeal.mockReturnValueOnce({ seal: multiple[0] }).mockReturnValue(null);
  scanWatermarkPreview.mockReturnValue(code(multiple[0]));
  scanQrImage.mockReturnValue(code(multiple[1]));
  scanFooterSeals.mockImplementation(() => {
    expect(onProgress.mock.calls.map(([action]) => action.texts)).toEqual([[multiple[0]], [multiple[0], multiple[1]]]);
    return [];
  });
  decodePhoto(image, { returnPayload: true, onProgress });
  expect(onProgress).toHaveBeenCalledTimes(2);
  const checkpoint = onProgress.mock.calls[0][0];
  expect(checkpoint.texts).toEqual([multiple[0]]);
  // Checkpointing is collection, not signature verification.
  expect((await verifyQRedSeals([single], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI")).status).toBe("INVALID");
});

it("does not report navigation or unrelated QR text as seal progress", () => {
  const onProgress = vi.fn();
  scanWatermarkPreview.mockReturnValue({ data: "https://qred.org" });
  scanQrImage.mockReturnValue({ data: "https://example.test" });
  decodePhoto(image, { returnPayload: true, onProgress });
  expect(onProgress).not.toHaveBeenCalled();
});

// Send each recovered chunk before another synchronous attempt. The
// watchdog may terminate a blocked worker before the reader returns.
it.each(["page-preview", "footer", "alignment"])("checkpoints a chunk before the next %s attempt can block", stage => {
  const onProgress = vi.fn();
  const scanner = stage === "page-preview" ? scanPageAlignedPreview : stage === "footer" ? scanFooterSeals : scanPageAlignedImage;
  scanner.mockImplementation((_image, { onSeal }) => {
    onSeal(multiple[0]);
    expect(onProgress).toHaveBeenCalledWith({ status: "found-multiple", texts: [multiple[0]] });
    // Simulate termination during the next attempt, before the helper returns.
    throw new Error("terminated during the next synchronous attempt");
  });
  expect(() => decodePhoto(image, { returnPayload: true, onProgress })).toThrow("terminated");
  expect(onProgress).toHaveBeenCalledTimes(1);
});

// A stage checkpoint may outlive a stalled decoder. Report only fixed
// names and elapsed time, never document pixels, decoded text or seal bytes.
it("keeps unrecognized reader stages out of the last useful timing checkpoint", () => {
  const onStage = vi.fn();
  vi.spyOn(performance, "now").mockReturnValue(500);
  scanQrImage.mockImplementation((_data, _width, _height, options) => {
    options.onStage("qr-rescaled");
    for (const value of ["Fictional archive shelf", single, qrPayloadBytes(single), image.data, "__proto__"]) {
      options.onStage(value);
    }
    throw new Error("interrupted reader");
  });
  expect(() => decodePhoto(image, { onStage })).toThrow("interrupted reader");
  expect(onStage).toHaveBeenCalledTimes(2);
  expect(onStage.mock.calls).toEqual([
    [{ stage: "general-qr", elapsedMs: 0 }], [{ stage: "qr-rescaled", elapsedMs: 0 }],
  ]);
});

it("reports only fixed stage names and relative elapsed times before actual attempts", () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const stages = [];
  const onStage = stage => stages.push(stage);
  scanPageAlignedPreview.mockImplementation(() => { now += 10; return []; });
  scanRectifiedSeal.mockImplementation(() => { now += 100; return null; });
  scanWatermarkPreview.mockImplementation(() => { now += 20; return null; });
  scanQrImage.mockImplementation(() => { now += 30; return null; });
  scanFooterSeals.mockImplementation(() => { now += 40; return []; });
  scanPageAlignedImage.mockImplementation(() => { now += 50; return []; });
  decodePhoto(image, { returnPayload: true, onStage });
  expect(stages).toEqual([
    { stage: "scan-evidence", elapsedMs: 0 },
    { stage: "page-aligned-preview", elapsedMs: 0 },
    { stage: "scan-evidence", elapsedMs: 10 },
    { stage: "rectified-fast", elapsedMs: 10 },
    { stage: "watermark-preview", elapsedMs: 110 },
    { stage: "ordinary-qr", elapsedMs: 130 },
    { stage: "footer", elapsedMs: 160 },
    { stage: "watermark-regions", elapsedMs: 200 },
    { stage: "curved-page", elapsedMs: 200 },
    { stage: "rectified-wide", elapsedMs: 200 },
    { stage: "page-aligned", elapsedMs: 300 },
    { stage: "general-qr", elapsedMs: 350 },
  ]);
});

it("retains the last stage checkpoint when an attempt blocks and reports no skipped stages", () => {
  let now = 500;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const onStage = vi.fn();
  scanRectifiedSeal.mockImplementation(() => {
    expect(onStage).toHaveBeenLastCalledWith({ stage: "rectified-fast", elapsedMs: 0 });
    now += PHOTO_SCAN_BUDGET_MS + 1;
    return null;
  });
  decodePhoto(image, { returnPayload: true, onStage });
  expect(onStage.mock.calls.map(([stage]) => stage)).toEqual([
    { stage: "scan-evidence", elapsedMs: 0 }, { stage: "page-aligned-preview", elapsedMs: 0 },
    { stage: "scan-evidence", elapsedMs: 0 }, { stage: "rectified-fast", elapsedMs: 0 },
  ]);
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
});

it("does not report outcomes for methods skipped after an earlier attempt exhausts the deadline", () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanPageAlignedPreview.mockImplementation(() => { now += PHOTO_SCAN_BUDGET_MS; return []; });
  const decisions = [], stages = [];
  decodePhoto(image, { returnPayload: true,
    onStage: ({ stage }) => stages.push(stage), onDecision: decision => decisions.push(decision) });
  expect(stages).toEqual(["scan-evidence", "page-aligned-preview"]);
  expect(decisions).toEqual([
    { stage: "page-aligned-preview", decision: "uncertain", reason: "inspection-interrupted", elapsedMs: 0 },
    { stage: "page-aligned-preview", decision: "interrupted", reason: "deadline", elapsedMs: PHOTO_SCAN_BUDGET_MS },
  ]);
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanWatermarkRegions).not.toHaveBeenCalled();
});

it("reports the direct QR stage for non-payload callers without exposing recovered content", () => {
  const onStage = vi.fn();
  scanQrImage.mockReturnValue(code(single));
  decodePhoto(image, { onStage });
  expect(scanPageAlignedPreview).not.toHaveBeenCalled();
  expect(onStage).toHaveBeenCalledTimes(1);
  expect(onStage).toHaveBeenCalledWith({ stage: "general-qr", elapsedMs: expect.any(Number) });
  expect(Object.keys(onStage.mock.calls[0][0]).sort()).toEqual(["elapsedMs", "stage"]);
});

it("timestamps the specific final fallback before the worker starts it", () => {
  let now = 100;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanQrImage.mockImplementation((_data, _width, _height, { onStage }) => {
    now += 75;
    onStage("qr-filtered");
    return null;
  });
  const onStage = vi.fn();
  decodePhoto(image, { onStage });
  expect(onStage.mock.calls.flat()).toEqual([
    { stage: "general-qr", elapsedMs: 0 }, { stage: "qr-filtered", elapsedMs: 75 },
  ]);
});

// Bound the ordinary preflight. A 12 MP jsQR miss can exhaust the watchdog
// before footer isolation or wider recovery. Limit the quick read while
// keeping the original pixels available for dense codes in later passes.
it.each([[8000, 1300, 3300], [4000, 500, 1500]])(
  "leaves wider recovery reachable after the ordinary preflight allowance (%s ms overall)",
  (maxDurationMs, ordinaryStart, ordinaryEnd) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    scanWatermarkPreview.mockImplementation(() => { now = ordinaryStart; return null; });
    scanQrImage.mockImplementation((_data, _width, _height, options) => {
      expect(options.maxScanPixels).toBe(1_500_000);
      expect(options.shouldContinue()).toBe(true);
      now = ordinaryEnd - 1;
      expect(options.shouldContinue()).toBe(true);
      now = ordinaryEnd;
      expect(options.shouldContinue()).toBe(false);
      return null;
    });
    scanFooterSeals.mockImplementation((_image, { shouldContinue }) => {
      expect(shouldContinue()).toBe(true); return [];
    });
    scanRectifiedSeal.mockReturnValueOnce(null).mockImplementationOnce((_image, { shouldContinue }) => {
      expect(shouldContinue()).toBe(true); return { seal: single };
    });
    expect(decodePhoto(image, { returnPayload: true, maxDurationMs })).toEqual({ status: "found", text: single });
    expect(scanRectifiedSeal).toHaveBeenCalledTimes(2);
    expect(scanQrImage).toHaveBeenCalledTimes(1);
  });

it("does not let the ordinary allowance extend the overall photo deadline", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanWatermarkPreview.mockImplementation(() => { now = PHOTO_SCAN_BUDGET_MS - 1000; return null; });
  scanQrImage.mockImplementation((_data, _width, _height, { shouldContinue }) => {
    now = PHOTO_SCAN_BUDGET_MS - 1; expect(shouldContinue()).toBe(true);
    now = PHOTO_SCAN_BUDGET_MS; expect(shouldContinue()).toBe(false);
    return null;
  });
  expect(decodePhoto(image, { returnPayload: true }).status).toBe("feedback");
  expect(scanFooterSeals).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).toHaveBeenCalledTimes(1);
});

it.each([[0, 15000], [45000, 52500]])(
  "leaves wider recovery time after a region pass starting at %i ms reaches its allowance", (start, end) => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scanFooterSeals.mockImplementation(() => { now = start; return []; });
  scanWatermarkRegions.mockImplementation((_image, { shouldContinue, onSeal }) => {
    expect(shouldContinue()).toBe(true);
    onSeal(multiple[0]);
    now = end;
    expect(shouldContinue()).toBe(false);
    return [{ seal: multiple[0] }];
  });
  scanPageAlignedImage.mockImplementation((_image, { shouldContinue }) => {
    expect(shouldContinue()).toBe(true);
    return multiple.slice(1).map(seal => ({ seal }));
  });
  const progress = vi.fn();
  const result = decodePhoto(image, { returnPayload: true, onProgress: progress });
  expect(progress).toHaveBeenCalledWith({ status: "found-multiple", texts: [multiple[0]] });
  expect(result.texts.sort()).toEqual([...multiple].sort());
});

it("stops region attempts when their real collection is complete, without skipping signature checks", async () => {
  scanWatermarkRegions.mockImplementation((_image, { shouldContinue, onSeal }) => {
    for (const seal of multiple) {
      expect(shouldContinue()).toBe(true);
      onSeal(seal);
    }
    expect(shouldContinue()).toBe(false);
    return multiple.map(seal => ({ seal }));
  });
  const result = decodePhoto(image, { returnPayload: true });
  expect(result).toEqual({ status: "found-multiple", texts: multiple });
  expect(scanPageAlignedImage).not.toHaveBeenCalled();
  expect(scanCurvedPageSeal).not.toHaveBeenCalled();
  await expect(verifyQRedSeals(result.texts, publicKey)).resolves.toMatchObject({ status: "VALID" });
});

// Searching dark regions must leave time for pale watermarks. Even finding
// the crops can spend the entire preflight allowance before decoding starts.
it("moves on to alignment when locating dark regions exhausts preflight", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  footerQrRegions.mockImplementation((_image, { shouldContinue }) => {
    now = 999;
    expect(shouldContinue()).toBe(true);
    now = 1000;
    expect(shouldContinue()).toBe(false);
    return [{ x: 0, y: 0, width: 100, height: 100 }];
  });
  scanRectifiedSeal.mockReturnValue({ seal: single });
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 8000 }))
    .toEqual({ status: "found", text: single });
  expect(footerQrRegions).toHaveBeenCalledOnce();
  expect(scanFooterSeals).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).toHaveBeenCalledOnce();
});

// An interrupted, confirmed sheet needs the remaining photo time for its
// other codes. Switching to watermark alignment can strand a partial sheet.
// Re-reading the first crop must not duplicate its checkpoint.
it.each([[8000, 1000], [60_000, 3000]])(
  "resumes a confirmed sheet under the original %i ms deadline after %i ms of preflight",
  async (maxDurationMs, preflightEnd) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const sheets = multiple.map(seal => sealSheetString(seal));
    const regions = sheets.map((_, index) => ({ x: index * 80, y: 0, width: 70, height: 70 }));
    const onProgress = vi.fn();
    footerQrRegions.mockImplementation(() => { now = 100; return regions; });
    scanFooterSeals.mockImplementationOnce((_image, options) => {
      expect(options.regions).toBe(regions);
      now = preflightEnd - 1;
      expect(options.shouldContinue()).toBe(true);
      options.onSeal(sheets[0]);
      now = preflightEnd;
      expect(options.shouldContinue()).toBe(false);
      return [code(sheets[0])];
    }).mockImplementationOnce((_image, options) => {
      expect(options.regions).toBe(regions);
      expect(options.shouldContinue()).toBe(true);
      expect(onProgress).toHaveBeenCalledOnce();
      for (const sheet of sheets) options.onSeal(sheet);
      now = maxDurationMs - 1;
      expect(options.shouldContinue()).toBe(true);
      now = maxDurationMs;
      expect(options.shouldContinue()).toBe(false);
      return sheets.map(code);
    });

    const result = decodePhoto(image, { returnPayload: true, maxDurationMs, onProgress });
    expect(footerQrRegions).toHaveBeenCalledOnce();
    expect(scanFooterSeals).toHaveBeenCalledTimes(2);
    expect(createPageAlignedScanner).not.toHaveBeenCalled();
    expect(onProgress.mock.calls.map(([action]) => action.texts))
      .toEqual(sheets.map((_, index) => sheets.slice(0, index + 1)));
    expect(result).toEqual({ status: "found-multiple", texts: sheets });
    await expect(verifyQRedSeals(result.texts, publicKey)).resolves.toMatchObject({ status: "VALID", seal_sheet: true });
  });

it.each([999, 8000])("does not restart a sheet after a pass ending at %i ms of an 8000 ms scan", elapsed => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const sheet = sealSheetString(multiple[0]);
  footerQrRegions.mockReturnValue([{ x: 0, y: 0, width: 100, height: 100 }]);
  scanFooterSeals.mockImplementationOnce((_image, { onSeal }) => {
    onSeal(sheet);
    now = elapsed;
    return [code(sheet)];
  });
  expect(decodePhoto(image, { returnPayload: true, maxDurationMs: 8000 }))
    .toEqual({ status: "found-multiple", texts: [sheet] });
  expect(scanFooterSeals).toHaveBeenCalledOnce();
  expect(createPageAlignedScanner).not.toHaveBeenCalled();
});

it("reads a confirmed dark seal sheet before starting watermark alignment", async () => {
  const sheet = sealSheetString(single);
  footerQrRegions.mockReturnValue([{ x: 0, y: 0, width: 100, height: 100 }]);
  scanFooterSeals.mockImplementation((_image, { onSeal }) => { onSeal(sheet); return [code(sheet)]; });
  expect(decodePhoto(image, { returnPayload: true })).toEqual({ status: "found-multiple", texts: [sheet] });
  expect(scanPageAlignedPreview).not.toHaveBeenCalled();
  expect(scanRectifiedSeal).not.toHaveBeenCalled();
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
  expect(await verifyQRedSeals([sheet], publicKey)).toMatchObject({ status: "VALID", seal_sheet: true });
});

it("retries the same late aligned scanner after a failed multipart digest and retains its good pieces", async () => {
  const bytes = qrPayloadBytes(multiple[0]); bytes[bytes.length - 1] ^= 1;
  const damaged = sealString(bytes), first = [damaged, ...multiple.slice(1)], progress = vi.fn();
  scanPageAlignedImage.mockImplementationOnce((_image, { onSeal }) => {
    first.forEach(onSeal);
    return first.map(seal => ({ seal }));
  }).mockImplementationOnce((_image, { onSeal, shouldContinue }) => {
    expect(shouldContinue()).toBe(true);
    const { acceptPayload } = createPageAlignedScanner.mock.calls[0][1];
    expect(first.every(seal => !acceptPayload(seal))).toBe(true);
    expect(acceptPayload(multiple[0])).toBe(true);
    onSeal(multiple[0]);
    return [{ seal: multiple[0] }];
  });
  const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey, onProgress: progress });
  expect(result).toEqual({ status: "found-multiple", texts: multiple });
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(2);
  expect(createPageAlignedScanner).toHaveBeenCalledOnce();
  expect(createPhotoScanPreparation).toHaveBeenCalledOnce();
  expect(progress.mock.calls.map(([action]) => action.texts.length)).toEqual([1, 2, 3]);
  await expect(verifyQRedSeals(result.texts, publicKey)).resolves.toMatchObject({ status: "VALID" });
});

it("bounds repeated late multipart misses to three aligned passes without discarding the failure", async () => {
  const bytes = qrPayloadBytes(multiple[0]); bytes[bytes.length - 1] ^= 1;
  const first = [sealString(bytes), ...multiple.slice(1)];
  scanPageAlignedImage.mockReturnValue(first.map(seal => ({ seal })));
  const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey });
  expect(result).toEqual({ status: "found-multiple", texts: first });
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(3);
  expect(createPageAlignedScanner).toHaveBeenCalledOnce();
  expect(createPhotoScanPreparation).toHaveBeenCalledOnce();
  await expect(verifyQRedSeals(result.texts, publicKey)).resolves.toMatchObject({ status: "INVALID" });
});

it("does not start a second aligned pass after multipart checking consumes the shared deadline", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const bytes = qrPayloadBytes(multiple[0]); bytes[bytes.length - 1] ^= 1;
  const first = [sealString(bytes), ...multiple.slice(1)];
  scanPageAlignedImage.mockReturnValue(first.map(seal => ({ seal })));
  const result = await decodePhotoWithRecovery(image, { returnPayload: true, publicKey, maxDurationMs: 8000,
    onRejectedCandidate: () => { now = 8000; } });
  expect(result).toMatchObject({ status: "found-multiple", texts: first, timedOut: true });
  expect(scanPageAlignedImage).toHaveBeenCalledOnce();
  expect(createPhotoScanPreparation).toHaveBeenCalledOnce();
});

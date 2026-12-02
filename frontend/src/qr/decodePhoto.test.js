import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrData } from "../qredQr.js";
import { sealSheetString } from "../sealFormat.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { decodePhoto } from "./decodePhoto.js";
import { PHOTO_SCAN_BUDGET_MS } from "./photoScanBudget.js";
import { scanQrImage, scanWatermarkPreview } from "./scanQrImage.js";
import { scanPageAlignedImage, scanPageAlignedPreview } from "./pageAlignedScan.js";
import { footerQrRegions, scanFooterSeals } from "./footerSealScan.js";
import { scanWatermarkRegions } from "./watermarkRegionScan.js";
import { scanRectifiedSeal, createRectifiedSealScanner, prepareCurvedPageScan } from "./rectifiedSealScan.js";

vi.mock("./scanQrImage.js", () => ({ scanQrImage: vi.fn(), scanWatermarkPreview: vi.fn() }));
vi.mock("./pageAlignedScan.js", () => ({ scanPageAlignedImage: vi.fn(), scanPageAlignedPreview: vi.fn() }));
vi.mock("./footerSealScan.js", () => ({ scanFooterSeals: vi.fn(), footerQrRegions: vi.fn(() => []) }));
vi.mock("./watermarkRegionScan.js", () => ({ scanWatermarkRegions: vi.fn() }));
vi.mock("./rectifiedSealScan.js", () => ({
  scanRectifiedSeal: vi.fn(), createRectifiedSealScanner: vi.fn(), prepareCurvedPageScan: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const image = { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4) };
let single, multiple;
const scanCurvedPageSeal = vi.fn();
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
  createRectifiedSealScanner.mockReset().mockImplementation(image => options => scanRectifiedSeal(image, options));
  scanFooterSeals.mockReset().mockReturnValue([]);
  footerQrRegions.mockReset().mockReturnValue([]);
  scanWatermarkRegions.mockReset().mockReturnValue([]);
  scanWatermarkPreview.mockReset().mockReturnValue(null);
  scanPageAlignedImage.mockReset().mockReturnValue([]);
  scanPageAlignedPreview.mockReset().mockReturnValue([]);
  scanRectifiedSeal.mockReset().mockReturnValue(null);
  scanCurvedPageSeal.mockReset().mockReturnValue(null);
  prepareCurvedPageScan.mockReset().mockReturnValue({ preferred: false, scan: scanCurvedPageSeal });
  scanQrImage.mockReset().mockReturnValue(null);
});

it("returns a complete seal from its predictable page position before wider searches, with normal authentication", async () => {
  scanPageAlignedPreview.mockReturnValue([{ seal: single }]);
  const stages = [];
  const action = decodePhoto(image, { returnPayload: true, onStage: ({ stage }) => stages.push(stage) });
  expect(action).toEqual({ status: "found", text: single });
  expect(stages).toEqual(["page-aligned-preview"]);
  expect(scanPageAlignedPreview).toHaveBeenCalledWith(image, {
    shouldContinue: expect.any(Function), onSeal: expect.any(Function),
  });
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
  expect(stages).toEqual(["page-aligned-preview"]);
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
  expect(scanRectifiedSeal).toHaveBeenCalledOnce();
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

it("caps an early curved miss and still searches other layouts without repeating the curve", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  prepareCurvedPageScan.mockReturnValue({ preferred: true, scan: scanCurvedPageSeal });
  scanCurvedPageSeal.mockImplementation(({ shouldContinue }) => {
    now = 149;
    expect(shouldContinue()).toBe(true);
    now = 150;
    expect(shouldContinue()).toBe(false);
    return null;
  });
  decodePhoto(image, { returnPayload: true, maxDurationMs: 300 });
  expect(scanCurvedPageSeal).toHaveBeenCalledOnce();
  expect(scanFooterSeals).toHaveBeenCalledOnce();
});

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
  expect(scanPageAlignedImage).toHaveBeenCalledWith(image, { deep: true, shouldContinue: expect.any(Function), onSeal: expect.any(Function) });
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
      shouldContinue: expect.any(Function) });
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
  expect(prepareCurvedPageScan).toHaveBeenCalledWith(image, mapping, expect.any(Function));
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
    { stage: "page-aligned-preview", elapsedMs: 0 },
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
    { stage: "page-aligned-preview", elapsedMs: 0 }, { stage: "rectified-fast", elapsedMs: 0 },
  ]);
  expect(scanWatermarkPreview).not.toHaveBeenCalled();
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

import { afterAll, beforeEach, expect, it, vi } from "vitest";

const scan = vi.hoisted(() => ({ quality: vi.fn(), frame: vi.fn(), action: vi.fn(), photo: vi.fn() }));
vi.mock("./pageCaptureQuality.js", () => ({ createPageCaptureGate: () => ({ update: scan.quality }) }));
vi.mock("./scanQrImage.js", () => ({ createQrFrameScanner: () => scan.frame }));
vi.mock("./decodePhoto.js", () => ({ qrFrameAction: scan.action }));
vi.mock("./decodePhotoRecovery.js", () => ({ decodePhotoWithRecovery: scan.photo }));
vi.mock("../verifier/photoReadingPixels.js", () => ({ preparePhotoReadingPixels: vi.fn() }));
const scope = { postMessage: vi.fn() };
vi.stubGlobal("self", scope);
await import("./photoScan.worker.js");
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.clearAllMocks();
  scan.quality.mockReturnValue({ ready: true, state: "ready" });
  scan.action.mockReturnValue({ status: "continue" });
});
const image = { data: new Uint8ClampedArray(24), width: 2, height: 3 };
const capture = () => scope.onmessage({ data: { image, live: true, requirePageQuality: true, returnPayload: true } });

// The submitted frame is already frozen in the worker and the caller's
// canvas. Acknowledge it before decoding so moving the phone cannot spoil it.
// Captured pages enter the bounded photo pipeline once. Repeating a live
// preview first adds latency and can spend the whole attempt on a miss.
it("announces capture before any seal work and recovers from that same image", async () => {
  scan.photo.mockImplementation(() => {
    expect(scope.postMessage).toHaveBeenCalledWith({ captured: true, quality: { ready: true, state: "ready" } });
    return { status: "found", text: "recovered seal" };
  });
  await capture();
  expect(scan.frame).not.toHaveBeenCalled();
  expect(scan.photo).toHaveBeenCalledWith(image, { returnPayload: true, publicKey: undefined, onProgress: expect.any(Function), onRejectedCandidate: expect.any(Function), onStage: expect.any(Function) });
  expect(scope.postMessage).toHaveBeenLastCalledWith({ action: { status: "found", text: "recovered seal" }, quality: { ready: true, state: "ready" } });
});

it("retains multipart recovery after an early capture acknowledgement", async () => {
  scan.action.mockReturnValue({ status: "found", text: "first chunk" });
  scan.photo.mockReturnValue({ status: "found-multiple", texts: ["first chunk", "second chunk"] });
  await capture();
  expect(scan.photo).toHaveBeenCalledWith(image, { returnPayload: true, publicKey: undefined, onProgress: expect.any(Function), onRejectedCandidate: expect.any(Function), onStage: expect.any(Function) });
  expect(scope.postMessage.mock.calls.at(-1)[0].action.texts).toHaveLength(2);
});

it("ends an unsuccessful captured-photo read with retake guidance", async () => {
  scan.photo.mockReturnValue({ status: "continue" });
  await capture();
  expect(scope.postMessage.mock.calls.at(-1)[0].action).toMatchObject({
    status: "feedback", message: expect.stringContaining("could not be read"),
  });
});

it("does not announce capture or run recovery for an unsteady frame", async () => {
  scan.quality.mockReturnValueOnce({ ready: false, state: "hold" });
  await capture();
  expect(scope.postMessage).toHaveBeenCalledTimes(1);
  expect(scope.postMessage.mock.calls[0][0].captured).toBeUndefined();
  expect(scan.frame).not.toHaveBeenCalled();
  expect(scan.photo).not.toHaveBeenCalled();
});

it("hands off a native capture without spending time decoding the preview", async () => {
  await scope.onmessage({ data: { image, live: true, requirePageQuality: true, captureOnly: true } });
  expect(scope.postMessage).toHaveBeenCalledTimes(1);
  expect(scan.quality).toHaveBeenCalledWith(image, undefined, { captureOnly: true });
  expect(scope.postMessage).toHaveBeenCalledWith({ captured: true, captureOnly: true, quality: { ready: true, state: "ready" } });
  expect(scan.photo).not.toHaveBeenCalled();
  expect(scan.frame).not.toHaveBeenCalled();
});

it("posts partial chunks separately before the final photo result", async () => {
  const progress = { status: "found-multiple", texts: ["partial"] };
  scan.photo.mockImplementation((_image, { onProgress }) => {
    onProgress(progress);
    return { status: "found-multiple", texts: ["partial", "final"] };
  });
  await capture();
  expect(scope.postMessage.mock.calls.map(([message]) => Object.keys(message)[0])).toEqual(["captured", "progress", "action"]);
  expect(scope.postMessage).toHaveBeenCalledWith({ progress });
});

it("posts only sanitized stage metadata before a synchronous decoder attempt", async () => {
  scan.photo.mockImplementation((_image, { onStage }) => {
    onStage({ stage: "rectified-fast", elapsedMs: 12.7, text: "private text", pixels: image.data });
    onStage({ stage: "private text", elapsedMs: 100 });
    expect(scope.postMessage).toHaveBeenLastCalledWith({ scanStage: { stage: "rectified-fast", elapsedMs: 13 } });
    return { status: "feedback", message: "No seal." };
  });
  await capture();
  expect(scope.postMessage.mock.calls.map(([message]) => Object.keys(message)[0])).toEqual(["captured", "scanStage", "action"]);
});

it("decodes an individual-seal preview without the whole-page capture gate", async () => {
  scan.action.mockReturnValue({ status: "found", text: "individual seal" });
  await scope.onmessage({ data: { image, live: true, returnPayload: true, sealOnly: true } });
  expect(scan.quality).not.toHaveBeenCalled();
  expect(scan.photo).not.toHaveBeenCalled();
  expect(scan.frame).toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenCalledWith({ action: { status: "found", text: "individual seal" } });
});

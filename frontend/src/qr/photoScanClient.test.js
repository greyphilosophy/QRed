/* @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLiveScanWorker, scanPhotoInWorker, preparePhotoReadingInWorker } from "./photoScanClient.js";
import { PHOTO_SCAN_BUDGET_MS } from "./photoScanBudget.js";

let worker, nextWorkers;
beforeEach(() => {
  worker = { postMessage: vi.fn(), terminate: vi.fn() };
  nextWorkers = [];
  // Constructor-safe across Vitest versions. Queue distinct workers rather
  // than using mockReturnValueOnce on a function invoked through new.
  vi.stubGlobal("Worker", vi.fn(function () { return nextWorkers.shift() ?? worker; }));
});
afterEach(() => vi.unstubAllGlobals());
const image = () => ({ data: new Uint8ClampedArray(24), width: 2, height: 3 });

it("retains a rejected candidate separately and keeps the original watchdog deadline", async () => {
  vi.useFakeTimers();
  try {
    const pixels = image(), candidate = { status: "found", text: "rejected original" };
    const pending = scanPhotoInWorker(pixels, { returnPayload: true, publicKey: "trusted public key" });
    expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ publicKey: "trusted public key" });
    vi.advanceTimersByTime(1000);
    worker.onmessage({ data: { rejectedCandidate: candidate } });
    expect(worker.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 1000);
    await expect(pending).resolves.toMatchObject({ ...candidate, timedOut: true });
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("preserves real multipart progress instead of merging a rejected candidate into it", async () => {
  vi.useFakeTimers();
  try {
    const pending = scanPhotoInWorker(image(), { returnPayload: true });
    worker.onmessage({ data: { rejectedCandidate: { status: "found", text: "rejected original" } } });
    const partial = { status: "found-multiple", texts: ["genuine partial"] };
    worker.onmessage({ data: { progress: partial } });
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS);
    await expect(pending).resolves.toMatchObject({ ...partial, timedOut: true });
  } finally { vi.useRealTimers(); }
});

it.each(["chosen photo", "captured live photo"])("retains complete multipart evidence and later parts at the original %s deadline", async mode => {
  vi.useFakeTimers();
  let live;
  try {
    const onResult = vi.fn(), onError = vi.fn();
    const pending = mode === "chosen photo" ? scanPhotoInWorker(image(), { returnPayload: true }) : null;
    if (!pending) {
      live = createLiveScanWorker({ onResult, onError, requirePageQuality: true, returnPayload: true });
      live.scan(image());
      worker.onmessage({ data: { captured: true, quality: { ready: true } } });
    }
    worker.onmessage({ data: { progress: { status: "found-multiple", texts: ["bad-0", "good-1", "good-2"] } } });
    worker.onmessage({ data: { rejectedCandidate: {
      status: "found-multiple", texts: ["bad-0", "good-1", "good-2", "good-3"],
    } } });
    vi.advanceTimersByTime(1000);
    worker.onmessage({ data: { progress: { status: "found-multiple", texts: ["good-0", "good-1", "other-record-0"] } } });
    expect(worker.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 1000);
    const result = pending ? await pending : onResult.mock.calls[0][0];
    expect(result).toMatchObject({ status: "found-multiple", timedOut: true,
      texts: ["bad-0", "good-1", "good-2", "good-3", "good-0", "other-record-0"] });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { live?.stop(); vi.useRealTimers(); }
});

it("reads the current public key for each live frame without restarting the camera worker", () => {
  let key = "first public key";
  const live = createLiveScanWorker({ onResult: vi.fn(), onError: vi.fn(), getPublicKey: () => key });
  live.scan(image());
  expect(worker.postMessage.mock.calls[0][0].publicKey).toBe(key);
  worker.onmessage({ data: { action: { status: "continue" } } });
  key = "replacement public key";
  live.scan(image());
  expect(worker.postMessage.mock.calls[1][0].publicKey).toBe(key);
  expect(Worker).toHaveBeenCalledTimes(1);
  live.stop();
});

it("reports sanitized photo stages without transferring the callback or accepting stale stages", async () => {
  const onStage = vi.fn(), controller = new AbortController();
  const pending = scanPhotoInWorker(image(), { signal: controller.signal, onStage });
  expect(worker.postMessage.mock.calls[0][0]).not.toHaveProperty("onStage");
  const receive = worker.onmessage;
  receive({ data: { scanStage: { stage: "footer", elapsedMs: 50.6, text: "private" } } });
  receive({ data: { scanStage: { stage: "private", elapsedMs: 80 } } });
  expect(onStage).toHaveBeenCalledWith({ stage: "footer", elapsedMs: 51 });
  controller.abort();
  receive({ data: { scanStage: { stage: "page-aligned", elapsedMs: 100 } } });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(onStage).toHaveBeenCalledTimes(1);
});

it("reports live stages only while their request is current and leaves the deadline intact", () => {
  vi.useFakeTimers();
  try {
    const onStage = vi.fn(), onResult = vi.fn();
    const live = createLiveScanWorker({ onStage, onResult, onError: vi.fn(), requirePageQuality: true });
    live.scan(image());
    const receive = worker.onmessage;
    receive({ data: { captured: true } });
    vi.advanceTimersByTime(5000);
    receive({ data: { scanStage: { stage: "page-aligned", elapsedMs: 4900, text: "private" } } });
    expect(onStage).toHaveBeenCalledWith({ stage: "page-aligned", elapsedMs: 4900 });
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 5000);
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ timedOut: true }));
    receive({ data: { scanStage: { stage: "footer", elapsedMs: PHOTO_SCAN_BUDGET_MS + 1 } } });
    expect(onStage).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    live.stop();
  } finally { vi.useRealTimers(); }
});

it("cancels background OCR preparation and ignores its late result", async () => {
  const controller = new AbortController(), pixels = image();
  const pending = preparePhotoReadingInWorker(pixels, { signal: controller.signal });
  expect(worker.postMessage).toHaveBeenCalledWith({ image: pixels, prepareReading: true }, [pixels.data.buffer]);
  const late = worker.onmessage;
  controller.abort();
  late({ data: { action: { image: pixels, codes: [] } } });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

// A transfer-list assertion alone cannot prove actual detachment.
it.each(["photo", "live", "OCR preparation"])("actually transfers the disposable %s pixel buffer", async mode => {
  const pixels = image(), expected = Array.from({ length: 24 }, (_, i) => i + 1);
  pixels.data.set(expected);
  const buffer = pixels.data.buffer, messages = [], onResult = vi.fn(), onError = vi.fn();
  worker.postMessage.mockImplementation((message, transfer) => {
    expect(transfer).toHaveLength(1);
    expect(transfer[0]).toBe(buffer);
    messages.push(structuredClone(message, { transfer }));
  });
  let live, pending;
  try {
    if (mode === "live") {
      live = createLiveScanWorker({ onResult, onError });
      expect(live.scan(pixels)).toBe(true);
      const rejected = image();
      expect(live.scan(rejected)).toBe(false);
      expect(rejected.data.byteLength).toBe(24);
    } else if (mode === "photo") pending = scanPhotoInWorker(pixels);
    else pending = preparePhotoReadingInWorker(pixels);
    expect(messages).toHaveLength(1);
    expect(buffer.byteLength).toBe(0);
    expect(messages[0].image).toMatchObject({ width: 2, height: 3 });
    expect(Array.from(messages[0].image.data)).toEqual(expected);
    const action = { status: "continue" };
    worker.onmessage({ data: { action } });
    if (pending) await expect(pending).resolves.toEqual(action);
    else expect(onResult).toHaveBeenCalledWith(action);
    expect(onError).not.toHaveBeenCalled();
  } finally { live?.stop(); }
});

// Transfer ownership instead of cloning a 12–48 MP pixel buffer.
it("transfers the original pixel buffer and terminates after returning all page chunks", async () => {
  const pixels = image();
  const pending = scanPhotoInWorker(pixels, { returnPayload: true });
  expect(worker.postMessage).toHaveBeenCalledWith({ image: pixels, returnPayload: true }, [pixels.data.buffer]);
  const action = { status: "found-multiple", texts: ["first", "second", "third", "fourth"] };
  worker.onmessage({ data: { action } });
  await expect(pending).resolves.toEqual(action);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("terminates on cancellation and ignores any queued result", async () => {
  const controller = new AbortController();
  const pending = scanPhotoInWorker(image(), { signal: controller.signal });
  const queuedResult = worker.onmessage;
  controller.abort();
  queuedResult({ data: { action: { status: "found", text: "stale" } } });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(worker.onmessage).toBeNull();
});

it("does not start a worker for an already cancelled scan", async () => {
  const controller = new AbortController(); controller.abort();
  await expect(scanPhotoInWorker(image(), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(Worker).not.toHaveBeenCalled();
});

it.each(["decode", "load", "message", "transfer"])("releases the worker on a %s error", async kind => {
  if (kind === "transfer") worker.postMessage.mockImplementation(() => { throw new Error("transfer failed"); });
  const pending = scanPhotoInWorker(image());
  if (kind === "decode") worker.onmessage({ data: { error: "Invalid photo" } });
  if (kind === "load") worker.onerror({ preventDefault: vi.fn() });
  if (kind === "message") worker.onmessageerror();
  await expect(pending).rejects.toBeInstanceOf(Error);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("keeps one live frame in flight without queuing older frames, and reuses the worker", () => {
  const onResult = vi.fn(), onError = vi.fn();
  const live = createLiveScanWorker({ onResult, onError, returnPayload: true });
  const first = image(), ignored = image(), latest = image();
  expect(live.scan(first)).toBe(true);
  expect(live.busy).toBe(true);
  expect(live.scan(ignored)).toBe(false);
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  expect(worker.postMessage).toHaveBeenCalledWith({ image: first, returnPayload: true, live: true }, [first.data.buffer]);
  const action = { status: "found-multiple", texts: ["one", "two", "three", "four"] };
  worker.onmessage({ data: { action } });
  expect(onResult).toHaveBeenCalledWith(action);
  expect(live.busy).toBe(false);
  expect(live.scan(latest)).toBe(true);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ image: latest, returnPayload: true, live: true }, [latest.data.buffer]);
  expect(Worker).toHaveBeenCalledTimes(1);
  expect(onError).not.toHaveBeenCalled();
  live.stop();
});

it("discards a live result on reset, then starts a fresh worker without reviving the old frame", () => {
  const first = worker, second = { postMessage: vi.fn(), terminate: vi.fn() };
  nextWorkers.push(first, second);
  const onResult = vi.fn(), onError = vi.fn();
  const live = createLiveScanWorker({ onResult, onError });
  live.scan(image());
  const late = first.onmessage;
  live.reset();
  expect(first.terminate).toHaveBeenCalledTimes(1);
  expect(live.busy).toBe(false);
  live.scan(image());
  late({ data: { action: { status: "found", text: "stale" } } });
  expect(live.busy).toBe(true);
  expect(onResult).not.toHaveBeenCalled();
  second.onmessage({ data: { action: { status: "continue" } } });
  expect(onResult).toHaveBeenCalledTimes(1);
  expect(onResult).toHaveBeenCalledWith({ status: "continue" });
  live.stop();
});

it("requests quality checks on the submitted frame and reports guidance before its seal result", () => {
  const order = [], onQuality = vi.fn(() => order.push("quality")), onResult = vi.fn(() => order.push("seal"));
  const live = createLiveScanWorker({ onQuality, onResult, onError: vi.fn(), requirePageQuality: true });
  const frame = image();
  live.scan(frame);
  expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ image: frame, requirePageQuality: true, frameTime: expect.any(Number) });
  const quality = { state: "framing", ready: false, corners: null }, action = { status: "continue" };
  worker.onmessage({ data: { quality, action } });
  expect(onQuality).toHaveBeenCalledWith(quality);
  expect(onResult).toHaveBeenCalledWith(action);
  expect(order).toEqual(["quality", "seal"]);
  live.stop();
});

// A capture acknowledgement is intermediate, not a decoder result. Retain
// the busy frame until its final result, except for a native still handoff.
it("acknowledges capture without releasing the frozen frame, and ignores a cancelled acknowledgement", () => {
  const onCaptured = vi.fn(), onResult = vi.fn(), onQuality = vi.fn();
  const live = createLiveScanWorker({ onCaptured, onResult, onQuality, onError: vi.fn(), requirePageQuality: true });
  live.scan(image());
  const receive = worker.onmessage, quality = { ready: true, state: "ready" };
  receive({ data: { captured: true, quality } });
  expect(onCaptured).toHaveBeenCalledTimes(1);
  expect(onQuality).toHaveBeenCalledWith(quality);
  expect(onResult).not.toHaveBeenCalled();
  expect(live.busy).toBe(true);
  expect(live.scan(image())).toBe(false);
  live.reset();
  receive({ data: { captured: true, quality } });
  receive({ data: { action: { status: "found", text: "late" } } });
  expect(onCaptured).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
});

it("stops a live session permanently and ignores its queued result", () => {
  const onResult = vi.fn();
  const live = createLiveScanWorker({ onResult, onError: vi.fn() });
  live.scan(image());
  const late = worker.onmessage;
  live.stop(); live.stop();
  late({ data: { action: { status: "found", text: "stale" } } });
  expect(onResult).not.toHaveBeenCalled();
  expect(live.scan(image())).toBe(false);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

// Native still handoff completes this request but must keep the same worker
// (and its page-movement gate) while the caller freezes capture.
it("preserves the live worker's movement gate when handing off a native still capture", () => {
  const onCaptured = vi.fn(), onResult = vi.fn();
  const live = createLiveScanWorker({ onCaptured, onResult, onError: vi.fn(), requirePageQuality: true });
  live.scan(image(), { captureOnly: true });
  expect(worker.postMessage.mock.calls[0][0].captureOnly).toBe(true);
  worker.onmessage({ data: { captured: true, captureOnly: true, quality: { ready: true } } });
  expect(onCaptured).toHaveBeenCalledWith({ captureOnly: true });
  expect(live.busy).toBe(false);
  expect(onResult).not.toHaveBeenCalled();
  expect(worker.terminate).not.toHaveBeenCalled();
  live.scan(image(), { captureOnly: true });
  expect(Worker).toHaveBeenCalledTimes(1);
  live.stop();
});

it.each(["decode", "load", "message", "transfer"])("stops live decoding on a %s error", kind => {
  const onError = vi.fn(), onResult = vi.fn();
  const live = createLiveScanWorker({ onResult, onError });
  if (kind === "transfer") worker.postMessage.mockImplementation(() => { throw new Error("transfer failed"); });
  live.scan(image());
  if (kind === "decode") worker.onmessage({ data: { error: "Invalid frame" } });
  if (kind === "load") worker.onerror({ preventDefault: vi.fn() });
  if (kind === "message") worker.onmessageerror();
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(live.scan(image())).toBe(false);
});

// The watchdog belongs to the caller, outside the synchronous decoder;
// a timer or Promise.race inside the blocked worker cannot interrupt jsQR.
it("terminates an unresponsive photo at 60 seconds and ignores queued success", async () => {
  vi.useFakeTimers();
  try {
    const pending = scanPhotoInWorker(image());
    const late = worker.onmessage;
    vi.advanceTimersByTime(59_999);
    expect(worker.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await expect(pending).resolves.toMatchObject({ status: "feedback", timedOut: true });
    late({ data: { action: { status: "found", text: "late" } } });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("delivers selected and captured photo results that arrive after the former eight-second cutoff", async () => {
  vi.useFakeTimers();
  try {
    const onResult = vi.fn(), action = { status: "found", text: "on time" };
    const pending = scanPhotoInWorker(image());
    vi.advanceTimersByTime(9000);
    worker.onmessage({ data: { action } });
    await expect(pending).resolves.toEqual(action);

    const live = createLiveScanWorker({ onResult, onError: vi.fn(), requirePageQuality: true });
    live.scan(image());
    worker.onmessage({ data: { captured: true } });
    vi.advanceTimersByTime(9000);
    expect(onResult).not.toHaveBeenCalled();
    worker.onmessage({ data: { action } });
    expect(onResult).toHaveBeenCalledWith(action);
    expect(vi.getTimerCount()).toBe(0);
    live.stop();
  } finally { vi.useRealTimers(); }
});

it("checkpoints partial chunks without settling or extending the deadline", async () => {
  vi.useFakeTimers();
  try {
    const settled = vi.fn();
    const pending = scanPhotoInWorker(image()).then(settled);
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 1000);
    worker.onmessage({ data: { progress: { status: "found-multiple", texts: ["first", "second"] } } });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(worker.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    await pending;
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ status: "found-multiple", texts: ["first", "second"], timedOut: true }));
  } finally { vi.useRealTimers(); }
});

it("keeps concurrent photo deadlines and partials independent", async () => {
  vi.useFakeTimers();
  try {
    const first = worker, second = { postMessage: vi.fn(), terminate: vi.fn() };
    nextWorkers.push(first, second);
    const one = scanPhotoInWorker(image());
    first.onmessage({ data: { progress: { status: "found-multiple", texts: ["first"] } } });
    vi.advanceTimersByTime(4000);
    const two = scanPhotoInWorker(image());
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 4000);
    await expect(one).resolves.toMatchObject({ texts: ["first"], timedOut: true });
    expect(second.terminate).not.toHaveBeenCalled();
    second.onmessage({ data: { action: { status: "found", text: "second" } } });
    await expect(two).resolves.toEqual({ status: "found", text: "second" });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it.each(["success", "cancel", "load", "message", "decode", "transfer"])("clears the photo deadline after %s", async kind => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    if (kind === "transfer") worker.postMessage.mockImplementation(() => { throw new Error("transfer failed"); });
    const pending = scanPhotoInWorker(image(), { signal: controller.signal });
    if (kind === "success") worker.onmessage({ data: { action: { status: "found", text: "on time" } } });
    if (kind === "cancel") controller.abort();
    if (kind === "load") worker.onerror({ preventDefault: vi.fn() });
    if (kind === "message") worker.onmessageerror();
    if (kind === "decode") worker.onmessage({ data: { error: "Invalid photo" } });
    if (kind === "success") await expect(pending).resolves.toMatchObject({ text: "on time" });
    else if (kind === "cancel") await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else await expect(pending).rejects.toBeInstanceOf(Error);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS + 1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

// OCR pixel preparation is a separate operation with its own caller.
it("does not apply the seal-reading deadline to OCR preparation", async () => {
  vi.useFakeTimers();
  try {
    const pending = preparePhotoReadingInWorker(image());
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS + 1);
    expect(worker.terminate).not.toHaveBeenCalled();
    const action = { image: image(), codes: [] };
    worker.onmessage({ data: { action } });
    await expect(pending).resolves.toEqual(action);
  } finally { vi.useRealTimers(); }
});

// Termination discards the worker's page-movement gate. Do not recapture
// unchanged paper forever; an explicit reset resumes the session.
it("bounds a captured live photo, preserves chunks, and requires reset before recapture", () => {
  vi.useFakeTimers();
  try {
    const onResult = vi.fn(), onError = vi.fn();
    const live = createLiveScanWorker({ onResult, onError, requirePageQuality: true });
    live.scan(image());
    const late = worker.onmessage;
    worker.onmessage({ data: { captured: true, quality: { ready: true } } });
    worker.onmessage({ data: { progress: { status: "found-multiple", texts: ["partial"] } } });
    // Repeated intermediate acknowledgements must not renew the deadline.
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 1);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.onmessage({ data: { captured: true, quality: { ready: true } } });
    expect(vi.getTimerCount()).toBe(1);
    expect(live.scan(image())).toBe(false);
    vi.advanceTimersByTime(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(live.busy).toBe(false);
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ texts: ["partial"], timedOut: true }));
    expect(live.scan(image())).toBe(false);
    late({ data: { action: { status: "found", text: "late" } } });
    expect(onResult).toHaveBeenCalledTimes(1);
    live.reset();
    const second = { postMessage: vi.fn(), terminate: vi.fn() };
    nextWorkers.push(second);
    expect(live.scan(image())).toBe(true);
    second.onmessage({ data: { captured: true, quality: { ready: true } } });
    second.onmessage({ data: { action: { status: "found", text: "fresh" } } });
    expect(onResult).toHaveBeenLastCalledWith({ status: "found", text: "fresh" });
    expect(onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    live.stop();
  } finally { vi.useRealTimers(); }
});

it.each(["reset", "stop", "result", "error"])("clears a captured live deadline on %s", kind => {
  vi.useFakeTimers();
  try {
    const onResult = vi.fn(), onError = vi.fn();
    const live = createLiveScanWorker({ onResult, onError });
    live.scan(image());
    worker.onmessage({ data: { captured: true } });
    expect(vi.getTimerCount()).toBe(1);
    if (kind === "reset") live.reset();
    if (kind === "stop") live.stop();
    if (kind === "result") worker.onmessage({ data: { action: { status: "continue" } } });
    if (kind === "error") worker.onerror({ preventDefault: vi.fn() });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS + 1);
    expect(onResult).toHaveBeenCalledTimes(kind === "result" ? 1 : 0);
    live.stop();
  } finally { vi.useRealTimers(); }
});

it("does not start a captured-photo deadline for native still handoff", () => {
  vi.useFakeTimers();
  try {
    const live = createLiveScanWorker({ onResult: vi.fn(), onError: vi.fn(), requirePageQuality: true });
    live.scan(image(), { captureOnly: true });
    expect(vi.getTimerCount()).toBe(0);
    worker.onmessage({ data: { captured: true, captureOnly: true, quality: { ready: true } } });
    expect(vi.getTimerCount()).toBe(0);
    expect(live.busy).toBe(false);
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS + 1);
    expect(worker.terminate).not.toHaveBeenCalled();
    live.stop();
  } finally { vi.useRealTimers(); }
});

it("retains the last safe stage without settling, extending the deadline, or losing chunks", async () => {
  vi.useFakeTimers();
  try {
    const settled = vi.fn();
    const pending = scanPhotoInWorker(image()).then(settled);
    const receive = worker.onmessage;
    receive({ data: { scanStage: { stage: "rectified-fast", elapsedMs: 0 } } });
    vi.advanceTimersByTime(7000);
    receive({ data: { scanStage: { stage: "ordinary-qr", elapsedMs: 6900, secret: "private" } } });
    receive({ data: { scanStage: { stage: "private", elapsedMs: 7000 } } });
    receive({ data: { progress: { status: "found-multiple", texts: ["partial"] } } });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS - 7000);
    await pending;
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ timedOut: true, texts: ["partial"],
      scanDiagnostic: { stage: "ordinary-qr", elapsedMs: 6900 } }));
    expect(settled.mock.calls[0][0].message).not.toContain("private");
    receive({ data: { scanStage: { stage: "footer", elapsedMs: PHOTO_SCAN_BUDGET_MS + 1 } } });
    expect(settled).toHaveBeenCalledTimes(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("keeps stage diagnostics local to each photo request", async () => {
  vi.useFakeTimers();
  try {
    const first = worker, second = { postMessage: vi.fn(), terminate: vi.fn() };
    nextWorkers.push(first, second);
    const one = scanPhotoInWorker(image()), two = scanPhotoInWorker(image());
    first.onmessage({ data: { scanStage: { stage: "footer", elapsedMs: 100 } } });
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS);
    await expect(one).resolves.toMatchObject({ scanDiagnostic: { stage: "footer", elapsedMs: 100 } });
    expect(await two).not.toHaveProperty("scanDiagnostic");
  } finally { vi.useRealTimers(); }
});

it("clears a live scan's stage metadata on reset", () => {
  vi.useFakeTimers();
  try {
    const onResult = vi.fn();
    const live = createLiveScanWorker({ onResult, onError: vi.fn() });
    live.scan(image());
    worker.onmessage({ data: { captured: true } });
    worker.onmessage({ data: { scanStage: { stage: "footer", elapsedMs: 500 } } });
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS);
    expect(onResult.mock.calls[0][0].scanDiagnostic).toEqual({ stage: "footer", elapsedMs: 500 });
    live.reset();
    worker = { postMessage: vi.fn(), terminate: vi.fn() };
    nextWorkers.push(worker);
    live.scan(image());
    worker.onmessage({ data: { captured: true } });
    vi.advanceTimersByTime(PHOTO_SCAN_BUDGET_MS);
    expect(onResult.mock.calls[1][0]).not.toHaveProperty("scanDiagnostic");
    live.stop();
  } finally { vi.useRealTimers(); }
});

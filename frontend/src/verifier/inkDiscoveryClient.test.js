/* @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discoverUnobservedInk, prepareInkDiscovery } from "./inkDiscoveryClient.js";

let worker;
beforeEach(() => {
  worker = { postMessage: vi.fn(), terminate: vi.fn() };
  vi.stubGlobal("Worker", vi.fn(function () { return worker; }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function source(width = 300, height = 160) {
  const getImageData = vi.fn((x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }));
  return { width, height, getContext: vi.fn(() => ({ getImageData })), getImageData };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function acceptTile(regions = [], options = {}) {
  const { tile } = worker.postMessage.mock.calls.at(-1)[0];
  const b = tile.core;
  worker.onmessage({ data: { type: "tile", result: { index: tile.index, complete: true, regions,
    processedPixels: tile.pixels, scannedPixels: (b.x1 - b.x0) * (b.y1 - b.y0), ...options } } });
}

// Do not transfer recognized text, caller functions, or a signed record.
it("transfers one bounded original tile at a time and never sends OCR or signed wording", async () => {
  const page = source(1344, 1704);
  const pending = discoverUnobservedInk(page, [{ text: "private observed text", signedText: "not allowed",
    confidence: 90, bbox: { x0: 10, y0: 10, x1: 100, y1: 29 } }]);
  expect(worker.postMessage.mock.calls).toHaveLength(1);
  const start = worker.postMessage.mock.calls[0][0];
  expect(Object.keys(start).sort()).toEqual(["plan", "scratch", "type"]);
  expect(Object.keys(start.plan).sort()).toEqual(["glyphHeight", "height", "horizontal", "kernel", "observations", "pad", "width"]);
  expect(JSON.stringify(start)).not.toContain("private observed text");
  expect(JSON.stringify(start)).not.toContain("not allowed");
  expect(JSON.stringify(start)).not.toContain("text");
  const hasFunction = value => typeof value === "function" ||
    Boolean(value && typeof value === "object" && Object.values(value).some(hasFunction));
  expect(hasFunction(start)).toBe(false);
  expect(page.getImageData).not.toHaveBeenCalled();
  worker.onmessage({ data: { type: "ready" } }); await flush();
  expect(page.getImageData).toHaveBeenCalledTimes(1);
  const [first, transfer] = worker.postMessage.mock.calls[1];
  expect(transfer).toEqual([first.image.data.buffer]);
  expect(first.image.width * first.image.height).toBeLessThanOrEqual(1_572_864);
  expect(first.image.height).toBeLessThan(page.height);
  expect(worker.postMessage.mock.calls).toHaveLength(2);
  acceptTile(); await flush();
  expect(page.getImageData).toHaveBeenCalledTimes(2);
  acceptTile();
  const result = await pending;
  expect(result.complete).toBe(true);
  expect(result.coverage).toMatchObject({ tiles: 2, scannedPixels: 1344 * 1704, processedPixels: 2472960 });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(worker.onmessage).toBeNull();
});

it("stops on abort, rejects AbortError, and ignores a queued result", async () => {
  const controller = new AbortController();
  const pending = discoverUnobservedInk(source(), [], { signal: controller.signal });
  worker.onmessage({ data: { type: "ready" } }); await flush();
  const receive = worker.onmessage;
  controller.abort();
  receive({ data: { type: "tile", result: {} } });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("does not start for an already aborted signal or exhausted allowance", async () => {
  const controller = new AbortController(); controller.abort();
  await expect(discoverUnobservedInk(source(), [], { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  await expect(discoverUnobservedInk(source(), [], { timeBudgetMs: 0 })).resolves.toMatchObject({ complete: false, reason: "deadline" });
  await expect(discoverUnobservedInk(source(), [], { maxPixels: 0 })).resolves.toMatchObject({ complete: false, reason: "pixel-limit" });
  expect(Worker).not.toHaveBeenCalled();
});

// A requested tile can have consumed its pixel allocation before a hard
// timeout/error. Count that bounded work, but never claim its area scanned.
it("keeps completed candidates and accounts for the in-flight tile when the external watchdog expires", async () => {
  vi.useFakeTimers();
  const pending = discoverUnobservedInk(source(1344, 1704), [], { timeBudgetMs: 50 });
  worker.onmessage({ data: { type: "ready" } }); await flush();
  const region = { bbox: { x0: 10, y0: 200, x1: 150, y1: 230 }, ink: 150, glyphs: 8 };
  const first = worker.postMessage.mock.calls.at(-1)[0].tile;
  acceptTile([region]); await flush();
  const second = worker.postMessage.mock.calls.at(-1)[0].tile;
  expect(second.index).not.toBe(first.index);
  const receive = worker.onmessage;
  vi.advanceTimersByTime(50);
  const result = await pending;
  expect(result).toMatchObject({ complete: false, reason: "deadline", regions: [region] });
  expect(result.coverage.processedPixels).toBe(first.pixels + second.pixels);
  expect(result.coverage.scannedPixels).toBe((first.core.x1 - first.core.x0) * (first.core.y1 - first.core.y0));
  expect(result.coverage.scannedPixels).toBeLessThan(1344 * 1704);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  receive({ data: { type: "ready" } });
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["worker", "message", "result", "constructor", "transfer", "read"])("reports %s failure as incomplete inspection, not as a clear page", async kind => {
  const page = source();
  if (kind === "constructor") Worker.mockImplementation(() => { throw new Error("no worker"); });
  if (kind === "read") page.getImageData.mockImplementation(() => { throw new Error("tainted"); });
  if (kind === "transfer") worker.postMessage.mockImplementation(() => { throw new Error("offline asset"); });
  const pending = discoverUnobservedInk(page, []);
  if (kind === "worker") worker.onerror({ preventDefault: vi.fn() });
  if (kind === "message") worker.onmessageerror();
  if (kind === "result") worker.onmessage({ data: { type: "tile", result: { index: 99 } } });
  if (kind === "read") { worker.onmessage({ data: { type: "ready" } }); await flush(); }
  await expect(pending).resolves.toMatchObject({ complete: false, reason: kind === "read" ? "read-error" : "worker-error" });
  if (kind !== "constructor") expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("supports asynchronous native-source tile adapters and disposes a read arriving after cancellation", async () => {
  let provide;
  const page = { width: 300, height: 160, readTile: vi.fn(() => new Promise(resolve => { provide = resolve; })) };
  const controller = new AbortController(), pending = discoverUnobservedInk(page, [], { signal: controller.signal });
  worker.onmessage({ data: { type: "ready" } });
  expect(page.readTile).toHaveBeenCalledWith(0, 0, 300, 160);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  const data = new Uint8ClampedArray(300 * 160 * 4).fill(123);
  provide({ width: 300, height: 160, data }); await flush();
  expect(data.every(value => value === 0)).toBe(true);
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
});

it("propagates an adapter's AbortError rather than treating cancellation as a successful partial reading", async () => {
  const page = { width: 300, height: 160, readTile: () => { throw new DOMException("cancelled", "AbortError"); } };
  const pending = discoverUnobservedInk(page, []);
  worker.onmessage({ data: { type: "ready" } });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

// A view with the requested dimensions can still share a larger retained
// buffer. Neither cancellation nor a transfer may touch that backing store.
it.each([[false, 4], [true, 4], [false, 0], [true, 0]])("never clears an invalid adapter view into retained pixels (cancelled=%s, offset=%i)", async (cancelled, offset) => {
  let provide;
  const controller = new AbortController();
  const sourcePixels = new Uint8ClampedArray(300 * 160 * 4 + 8).fill(73);
  const page = { width: 300, height: 160, readTile: () => new Promise(resolve => { provide = resolve; }) };
  const pending = discoverUnobservedInk(page, [], { signal: controller.signal });
  worker.onmessage({ data: { type: "ready" } });
  if (cancelled) { controller.abort(); await expect(pending).rejects.toMatchObject({ name: "AbortError" }); }
  provide({ width: 300, height: 160, data: sourcePixels.subarray(offset, offset + 300 * 160 * 4) });
  await flush();
  if (!cancelled) await expect(pending).resolves.toMatchObject({ complete: false, reason: "read-error" });
  expect(sourcePixels.every(value => value === 73)).toBe(true);
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
});

// Ownership of a fresh tile only is transferred, not a copy or an entire
// retained backing image. This mock performs the actual JS transfer.
it("detaches a disposable native adapter tile while preserving its independent source", async () => {
  const width = 300, height = 160, retained = new Uint8ClampedArray(width * height * 4).fill(73);
  retained[0] = 19;
  const data = retained.slice(), expected = Array.from(retained.slice(0, 8));
  const page = { width, height, readTile: vi.fn(() => ({ width, height, data })) };
  const received = [];
  worker.postMessage.mockImplementation((message, transfer = []) => {
    if (message.type === "tile") {
      expect(transfer).toHaveLength(1);
      expect(transfer[0]).toBe(data.buffer);
      received.push(structuredClone(message, { transfer }));
    }
  });
  const pending = discoverUnobservedInk(page, []);
  worker.onmessage({ data: { type: "ready" } }); await flush();
  expect(page.readTile).toHaveBeenCalledWith(0, 0, width, height);
  expect(received).toHaveLength(1);
  expect(data.byteLength).toBe(0);
  expect(received[0].image.data.byteLength).toBe(retained.byteLength);
  expect(Array.from(received[0].image.data.slice(0, 8))).toEqual(expected);
  received[0].image.data.fill(0);
  expect(Array.from(retained.slice(0, 8))).toEqual(expected);
  expect(retained.subarray(1).every(value => value === 73)).toBe(true);
  acceptTile();
  await expect(pending).resolves.toMatchObject({ complete: true });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("reports absent worker support explicitly and never reads the canvas", async () => {
  vi.stubGlobal("Worker", undefined);
  const page = source();
  await expect(discoverUnobservedInk(page, [])).resolves.toMatchObject({ complete: false, reason: "unsupported" });
  expect(page.getContext).not.toHaveBeenCalled();
});

it("skips uncontrolled pages and reports an offline fetch failure", async () => {
  const fetch = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { serviceWorker: {} });
  await expect(prepareInkDiscovery()).resolves.toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { serviceWorker: { controller: {} } });
  await expect(prepareInkDiscovery()).resolves.toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

// Some browsers deny access to the service worker before a fetch can even
// start. Optional caching must report unavailable without throwing.
it("tolerates a blocked service worker getter without requesting anything", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { get serviceWorker() { throw new DOMException("Blocked", "SecurityError"); } });
  await expect(prepareInkDiscovery()).resolves.toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

// Warm only the public worker code. A truncated download must not poison
// later attempts, and concurrent callers should share one complete download.
it("retries a failed worker body and reuses only the completed asset", async () => {
  vi.resetModules();
  const { prepareInkDiscovery: warm } = await import("./inkDiscoveryClient.js");
  const { default: workerUrl } = await import("./inkDiscovery.worker.js?worker&url");
  const body = Promise.withResolvers();
  const fetch = vi.fn()
    .mockResolvedValueOnce({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) })
    .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => { throw new Error("offline"); } })
    .mockResolvedValueOnce({ ok: true, arrayBuffer: () => body.promise });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { serviceWorker: { controller: {} } });
  await expect(warm()).resolves.toBe(false);
  await expect(warm()).resolves.toBe(false);
  const first = warm(), second = warm();
  const completed = vi.fn();
  void first.then(completed);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(completed).not.toHaveBeenCalled();
  body.resolve(new ArrayBuffer(10));
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  await expect(warm()).resolves.toBe(true);
  expect(fetch.mock.calls).toEqual([[workerUrl], [workerUrl], [workerUrl]]);
});

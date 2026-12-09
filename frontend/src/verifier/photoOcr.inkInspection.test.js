import { createHash } from "node:crypto";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import * as inkClient from "./inkDiscoveryClient.js";
import { createPhotoOcrReader } from "./photoOcr.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";
import { TEXT_RETRY_MS, TEXT_RETRY_PIXELS } from "./photoOcrRetry.js";

const box = { x0: 20, y0: 45, x1: 90, y1: 60 };
const observed = { text: "Read", confidence: 97, bbox: { x0: 10, y0: 10, x1: 50, y1: 25 } };
const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
const hash = data => createHash("sha256").update(data).digest("hex");
const pixels = canvas => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
const partial = regions => ({ regions, complete: false, reason: "pixels",
  coverage: { scannedPixels: 5000, totalPixels: 10000, processedPixels: 5500, tiles: 1 } });

function fixture({ inspectInk = true, discoverInk = vi.fn().mockResolvedValue(partial([{ bbox: box }])),
  onRecognize, reference = { text: "Read" }, width = 100, height = 100 } = {}) {
  const canvas = createCanvas(width, height), context = canvas.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, width, height);
  context.fillStyle = "#dedede"; context.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
  const prepared = createCanvas(width, height);
  prepared.getContext("2d").fillStyle = "white";
  prepared.getContext("2d").fillRect(0, 0, width, height);
  const engine = { setParameters: vi.fn().mockResolvedValue(), terminate: vi.fn().mockResolvedValue(),
    recognize: vi.fn(async image => { await onRecognize?.(image); return pack([observed]); }) };
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("ImageData", ImageData);
  const reader = createPhotoOcrReader(async () => engine, async () => ({ canvas: prepared, codes: [] }),
    { inspectInk, discoverInk });
  return { canvas, prepared, reader, engine, discoverInk, reference,
    read: () => reader.read(canvas, () => {}, reference) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps the optional detector outside the default OCR path", async () => {
  const warm = vi.spyOn(inkClient, "prepareInkDiscovery");
  const f = fixture({ inspectInk: false });
  try {
    const reading = await f.read();
    expect(warm).not.toHaveBeenCalled();
    expect(f.discoverInk).not.toHaveBeenCalled();
    expect(reading.inkInspection).toBeUndefined();
    expect(f.engine.recognize).toHaveBeenCalledTimes(1);
    expect(comparePageReading("Read", reading, f.canvas).status).toBe("matches");
  } finally { f.reader.dispose(); }
});

// Optional worker caching must never block primary OCR offline. Exercise
// the reader itself, including a read joining an already started warm-up.
it.each(["stalled", "rejected", "thrown"])("finishes OCR with a %s ink warm-up", async outcome => {
  const pending = Promise.withResolvers();
  const warm = vi.spyOn(inkClient, "prepareInkDiscovery").mockImplementation(() => {
    if (outcome === "thrown") throw new Error("Storage blocked");
    if (outcome === "rejected") return Promise.reject(new Error("Offline"));
    return pending.promise;
  });
  const f = fixture();
  try {
    const loading = f.reader.prepare(), reading = f.read();
    const result = await Promise.race([
      Promise.all([loading, reading]).then(([, value]) => value),
      new Promise(resolve => setTimeout(resolve, 0)),
    ]);
    expect(result, "The pending download must not hold up OCR").toBeDefined();
    expect(warm).toHaveBeenCalledOnce();
    expect(f.engine.recognize).toHaveBeenCalledExactlyOnceWith(f.canvas, {}, { text: true, blocks: true });
    expect(result.words.map(word => word.text)).toEqual(["Read"]);
    expect(result.inkInspection).toMatchObject({ complete: false, reason: "pixels" });
  } finally { pending.resolve(false); f.reader.dispose(); }
});

it("discovers from untouched pixels without signed text and returns inspection, not added words", async () => {
  const f = fixture(), before = hash(pixels(f.canvas));
  try {
    const reading = await f.read();
    expect(f.discoverInk).toHaveBeenCalledTimes(1);
    const [input, words, options] = f.discoverInk.mock.calls[0];
    expect(input).toBe(f.canvas);
    expect(input).not.toBe(f.prepared);
    expect(hash(pixels(input))).toBe(before);
    expect(words).toEqual([{ confidence: observed.confidence, bbox: observed.bbox }]);
    expect(options.maxPixels).toBe(TEXT_RETRY_PIXELS);
    expect(options.timeBudgetMs).toBeGreaterThan(0);
    expect(options.timeBudgetMs).toBeLessThanOrEqual(TEXT_RETRY_MS);
    expect(reading.words.map(word => word.text)).toEqual(["Read"]);
    expect(f.engine.recognize).toHaveBeenCalledTimes(1);
    expect(f.engine.recognize).toHaveBeenCalledWith(f.canvas, {}, { text: true, blocks: true });
    const comparison = comparePageReading("Read", reading, f.canvas);
    expect(comparison.status).toBe("uncertain");
    expect(comparison.differences).toEqual([]);
    const reviews = createReviewItems(comparison);
    expect(reviews.map(item => item.reason)).toEqual(["Unread text or marks", "Inspect remaining areas"]);
    expect(reviews.every(item => item.inspection)).toBe(true);
    expect(reviews[0].difference).toEqual({ boxes: [box] });
  } finally { f.reader.dispose(); }
});

// Optional discovery cannot erase a completed OCR result or imply
// that unexamined regions were clear when its worker is unavailable.
it("retains a completed reading and explicit incomplete inspection if discovery fails", async () => {
  const f = fixture({ discoverInk: vi.fn().mockRejectedValue(new Error("Worker unavailable")) });
  try {
    const reading = await f.read();
    expect(reading.words.map(word => word.text)).toEqual(["Read"]);
    expect(reading.inkInspection).toEqual({ regions: [], complete: false, reason: "unavailable" });
    const comparison = comparePageReading("Read", reading, f.canvas);
    expect(comparison.status).toBe("uncertain");
    expect(createReviewItems(comparison).map(item => item.id)).toEqual(["ink-incomplete"]);
  } finally { f.reader.dispose(); }
});

it("does not turn a completed search without candidates into an automatic all-marks verdict", async () => {
  const f = fixture({ discoverInk: vi.fn().mockResolvedValue({ regions: [], complete: true }) });
  try {
    const reading = await f.read(), comparison = comparePageReading("Read", reading, f.canvas);
    expect(comparison.status).toBe("matches");
    expect(comparison.inkInspection).toEqual({ regions: [], complete: true });
    expect(comparison.words[0].text).toBe("Read");
    expect(createReviewItems(comparison)).toEqual([]);
    expect(comparison).not.toHaveProperty("signature_valid");
  } finally { f.reader.dispose(); }
});

it("cancels optional discovery and rejects late results after the page is disposed", async () => {
  let finish, signal;
  const f = fixture({ discoverInk: vi.fn((_, __, options) => {
    signal = options.signal;
    return new Promise(resolve => { finish = resolve; });
  }) });
  const pending = f.read();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  f.reader.dispose();
  expect(signal.aborted).toBe(true);
  finish({ regions: [{ bbox: box }], complete: true });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(f.engine.terminate).toHaveBeenCalledTimes(1);
});

// Text recovery and later ink inspection share one allowance. Resetting the
// deadline or consumed pixels at the stage boundary would expand page work.
it("shares the retry deadline and processed-pixel allowance instead of starting a second budget", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const f = fixture({ width: 600, height: 800, reference: { text: "Paid" }, onRecognize: image => {
    if (image.width !== 600 || image.height !== 800) now += TEXT_RETRY_MS + 1;
  } });
  try {
    await f.read();
    const cropCalls = f.engine.recognize.mock.calls.filter(([image]) => image !== f.canvas);
    expect(cropCalls.length).toBeGreaterThan(0);
    const options = f.discoverInk.mock.calls[0][2];
    expect(options.timeBudgetMs).toBe(0);
    expect(options.maxPixels).toBeLessThan(TEXT_RETRY_PIXELS);
    expect(options.maxPixels).toBeGreaterThanOrEqual(0);
  } finally { f.reader.dispose(); }
});

// Read retained native pixels in bounded tiles when a source file
// is available. Never inspect the contrast-assisted canvas, resize
// a tile, or pass signed wording/layout into region discovery.
it("reads native source tiles without scaling and maps inspection locations back to the displayed photo", async () => {
  const native = createCanvas(400, 400), context = native.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, 400, 400);
  context.fillStyle = "#dedede"; context.fillRect(80, 180, 280, 60);
  native.naturalWidth = 400; native.naturalHeight = 400; native.decode = async () => {};
  const createObjectURL = vi.fn(() => "blob:native"), revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  vi.stubGlobal("Image", class { constructor() { return native; } });
  const discoverInk = vi.fn(async (source, words) => {
    expect(source.width).toBe(400); expect(source.height).toBe(400);
    expect(words).toEqual([{ confidence: 97, bbox: { x0: 40, y0: 40, x1: 200, y1: 100 } }]);
    const tile = await source.readTile(80, 180, 280, 60);
    expect(hash(tile.data)).toBe(hash(context.getImageData(80, 180, 280, 60).data));
    // Even a tile covering the entire native image must be independently
    // owned. Shape checks cannot distinguish a full-length aliased buffer.
    // This adapter must produce disposable pixels on every invocation.
    const original = hash(pixels(native));
    const whole = await source.readTile(0, 0, 400, 400);
    const repeat = await source.readTile(0, 0, 400, 400);
    for (const item of [tile, whole, repeat]) {
      expect(item.data.byteOffset).toBe(0);
      expect(item.data.byteLength).toBe(item.data.buffer.byteLength);
      expect(item.data.byteLength).toBe(item.width * item.height * 4);
    }
    expect(hash(whole.data)).toBe(original);
    expect(hash(repeat.data)).toBe(original);
    expect(repeat.data.buffer).not.toBe(whole.data.buffer);
    whole.data.fill(0);
    expect(hash(repeat.data)).toBe(original);
    expect(hash(pixels(native))).toBe(original);
    const fresh = await source.readTile(0, 0, 400, 400);
    expect(hash(fresh.data)).toBe(original);
    expect(fresh.data.buffer).not.toBe(whole.data.buffer);
    return { regions: [{ bbox: { x0: 80, y0: 180, x1: 360, y1: 240 } }], complete: true };
  });
  const f = fixture({ discoverInk, reference: { text: "Read", file: { type: "image/png", size: 1000 } } });
  try {
    const reading = await f.read();
    expect(reading.inkInspection.regions).toEqual([{ bbox: box }]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:native");
    expect(native.src).toBe("");
  } finally { f.reader.dispose(); }
});

it("includes discovery once when comparing the retained original OCR reading", () => {
  const reading = { words: [observed], originalReading: [observed], inkInspection: partial([{ bbox: box }]) };
  const comparison = comparePageReading("Read", reading, { width: 100, height: 100 });
  expect(comparison.originalComparison.inkInspection).toBeUndefined();
  expect(createReviewItems(comparison).map(item => item.id)).toEqual(["ink-0", "ink-incomplete"]);
});

function stalledNativeImage() {
  let finishDecode;
  const decode = vi.fn(() => new Promise(resolve => { finishDecode = resolve; })), revokeObjectURL = vi.fn();
  let image;
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:stalled-native"), revokeObjectURL });
  vi.stubGlobal("Image", class {
    naturalWidth = 400; naturalHeight = 400;
    constructor() { image = this; }
    decode() { return decode(); }
  });
  return { decode, revokeObjectURL, image: () => image, finish: () => finishDecode() };
}

// Image.decode can stall independently of the processing worker. A late
// decoded image cannot extend a retry budget or delay cancellation.
it("aborts a stalled native-image decode before the discovery worker starts", async () => {
  const native = stalledNativeImage();
  const f = fixture({ reference: { text: "Read", file: { type: "image/png", size: 1000 } } });
  const pending = f.read();
  await vi.waitFor(() => expect(native.decode).toHaveBeenCalledTimes(1));
  f.reader.dispose();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(f.discoverInk).not.toHaveBeenCalled();
  expect(native.image().src).toBe("");
  expect(native.revokeObjectURL).toHaveBeenCalledTimes(1);
  native.finish();
  await Promise.resolve();
  await Promise.resolve();
  expect(f.discoverInk).not.toHaveBeenCalled();
  expect(native.image().src).toBe("");
  expect(native.revokeObjectURL).toHaveBeenCalledTimes(1);
});

it("expires a stalled native-image decode inside the shared allowance and preserves completed OCR", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const native = stalledNativeImage();
  const discoverInk = vi.fn(async (_, __, options) => {
    expect(options.timeBudgetMs).toBe(0);
    return { regions: [], complete: false, reason: "deadline" };
  });
  const f = fixture({ discoverInk, reference: { text: "Read", file: { type: "image/png", size: 1000 } } });
  try {
    const pending = f.read();
    await vi.advanceTimersByTimeAsync(0);
    expect(native.decode).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(TEXT_RETRY_MS);
    const reading = await pending;
    expect(reading.words.map(word => word.text)).toEqual(["Read"]);
    expect(reading.inkInspection).toEqual({ regions: [], complete: false, reason: "deadline" });
    expect(native.image().src).toBe("");
    expect(native.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(discoverInk).toHaveBeenCalledTimes(1);
    expect(discoverInk.mock.calls[0][0]).toBe(f.canvas);
    native.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(discoverInk).toHaveBeenCalledTimes(1);
    expect(native.image().src).toBe("");
    expect(native.revokeObjectURL).toHaveBeenCalledTimes(1);
  } finally { f.reader.dispose(); }
});

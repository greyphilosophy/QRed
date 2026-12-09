import { setImmediate } from "node:timers/promises";
import * as baselineCodec from "../ocrBaseline.js";
import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { expect, it, vi } from "vitest";
import { buildSourceOcrBaseline } from "./sourceOcrBaseline.js";
import { pdfOcrViewport } from "./pdfOcrViewport.js";
import { createSourceOcr } from "./sourceOcr.js";
import { ocrCropHash, ocrWitnessBox } from "../ocrBaselinePixels.js";

const layout = [{ x: .05, y: .1, width: .6, height: .1 }, { x: .7, y: .5, width: .15, height: .1 }];
const reading = { text: "Route 23\n7", lines: layout };
const word = (text, x0, y0, x1, y1, confidence) => ({ text, confidence, bbox: { x0, y0, x1, y1 } });
const route = word("Route", 6, 11, 22, 19, 96), number = word("23", 24, 11, 30, 19, 55);
const digit = word("1", 72, 52, 78, 58, 61), weakArt = word("\\", 12, 71, 15, 82, 12);
function surface(width = 100, height = 100) {
  const ctx = createCanvas(width, height).getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, width, height); return ctx;
}
function fakePage(width, height, rotate = 0) {
  return { rotate, getViewport: ({ scale, rotation = rotate }) => ({ scale, rotation,
    width: scale * (rotation % 180 ? height : width), height: scale * (rotation % 180 ? width : height) }),
    render: () => ({ promise: Promise.resolve(), cancel() {} }) };
}

it("retains actual discrepancies with their canonical row and weak artwork outside the text", async () => {
  const ctx = surface(), before = structuredClone(reading);
  const baseline = await buildSourceOcrBaseline(reading, [route, number, digit, weakArt], ctx);
  expect(baseline).toMatchObject({ profile: 1, width: 100, height: 100, words: [
    { ...digit, line: 1 }, { ...weakArt, line: null },
  ] });
  expect(reading).toEqual(before);
  const raw = ctx.getImageData(12, 71, 3, 11).data;
  expect(baseline.words[1].inkHash).toBe(createHash("sha256").update(raw).digest("hex"));
});

it("hashes the full signed row and any protruding word, including ink outside disputed letters", async () => {
  const ctx = surface(), other = word("32", 24, 11, 30, 19, 95);
  const baseline = await buildSourceOcrBaseline(reading, [route, other, digit], ctx);
  const box = ocrWitnessBox(baseline.words[0], layout, 100, 100);
  const decoded = layout.map(line => Object.fromEntries(Object.entries(line).map(([key, n]) => [key, Math.round(n * 65535) / 65535])));
  expect(ocrWitnessBox(baseline.words[0], decoded, 100, 100)).toEqual(box);
  expect(box.x0).toBeLessThan(other.bbox.x0); expect(box.x1).toBeGreaterThan(other.bbox.x1);
  ctx.fillStyle = "black"; ctx.fillRect(8, 12, 1, 1);
  expect(await ocrCropHash(ctx, box)).not.toBe(baseline.words[0].inkHash);
  const exterior = { ...baseline.words[0], bbox: { x0: 0, y0: 4, x1: 80, y1: 25 } };
  expect(ocrWitnessBox(exterior, decoded, 100, 100)).toEqual(exterior.bbox);
});

// Banner backgrounds can move the word center outside a signed row. Partial
// overlap still belongs to text comparison and must not become artwork.
it("treats a wide banner word crossing signed text as an unresolved row reading", async () => {
  const ctx = surface(), readings = { text: "Orientation Complete", lines: [{ x: .37, y: .2, width: .26, height: .2 }] };
  // Both broad word boxes overlap the centered signed banner, although
  // their centers fall on opposite sides of its text rectangle.
  const left = word("Orientation", 8, 18, 51, 38, 96);
  const right = word("Complete", 52, 18, 92, 38, 95);
  const outside = word("/", 5, 42, 8, 55, 14);
  const baseline = await buildSourceOcrBaseline(readings, [left, right, outside], ctx);
  expect(baseline.words).toMatchObject([{ ...outside, line: null }]);
});

it("does not sign disputed lettering whose center belongs to two signed rows", async () => {
  const readings = { text: "One\nTwo", lines: [
    { x: .1, y: .1, width: .6, height: .1 }, { x: .1, y: .15, width: .6, height: .1 },
  ] };
  const ambiguous = word("Art", 22, 16, 34, 19, 66);
  expect(await buildSourceOcrBaseline(readings, [ambiguous], surface())).toBeUndefined();
});

it("does not attach a block for matching text, a missing unobserved word, or an invalid partial block", async () => {
  const ctx = surface();
  expect(await buildSourceOcrBaseline(reading, [route, number, { ...digit, text: "7" }], ctx)).toBeUndefined();
  expect(await buildSourceOcrBaseline(reading, [route, number], ctx)).toBeUndefined();
  for (const invalid of [{ ...weakArt, text: "two words" }, { ...weakArt, confidence: NaN }, digit]) {
    expect(await buildSourceOcrBaseline(reading, [route, number, digit, invalid], ctx)).toBeUndefined();
  }
  ctx.clearRect(weakArt.bbox.x0, weakArt.bbox.y0, 1, 1);
  expect(await buildSourceOcrBaseline(reading, [digit, weakArt], ctx)).toBeUndefined();
});

// Apply the actual wire limit including hashes; never truncate a disputed
// region or attach only the convenient portion of a page's observations.
it("omits the entire block when candidate count, encoded bytes, or witness work exceed the limit", async () => {
  const ctx = surface();
  const outside = Array.from({ length: 257 }, (_, i) => word("?", i % 99, 70 + Math.floor(i / 99), i % 99 + 1, 71 + Math.floor(i / 99), 30));
  expect(await buildSourceOcrBaseline(reading, [digit, ...outside], ctx)).toBeUndefined();
  expect(await buildSourceOcrBaseline(reading, outside.slice(0, 40).map(w => ({ ...w, text: "x".repeat(500) })), ctx)).toBeUndefined();
  const large = surface(2000, 1200);
  expect(await buildSourceOcrBaseline({ text: "ONE", lines: [{ x: 0, y: 0, width: 1, height: 1 }] },
    [word("TWO", 5, 5, 10, 10, 90)], large)).toBeUndefined();
});

// Leave enough room for ceil() on both axes. Otherwise the photo snapshot
// would silently resample this raster after rendering at the area limit.
it("shares the displayed rotation, native 2× sampling and bounded rounded dimensions with the PDF verifier", () => {
  const rotated = pdfOcrViewport(fakePage(612, 792, 90));
  expect(rotated).toMatchObject({ scale: 2, width: 1584, height: 1224, rotation: 90 });
  for (const [w, h] of [[8192, 64], [1225, 1225], [1900.2, 2700.8]]) {
    const viewport = pdfOcrViewport(fakePage(w, h, 270));
    const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
    expect(Math.max(width, height)).toBeLessThanOrEqual(4096);
    expect(width * height).toBeLessThanOrEqual(6_000_000);
  }
});

// A cancelled PDF.js render can still own the raster after cancel() returns.
// Wait for settlement before destroying it, even on the optional second pass.
it.each(["primary", "baseline"])("waits for a cancelled %s render to release its canvas", async pass => {
  const started = Promise.withResolvers(), render = Promise.withResolvers();
  const controller = new AbortController(), cancel = vi.fn();
  const page = fakePage(50, 50);
  page.render = () => {
    started.resolve();
    return { promise: render.promise, cancel };
  };
  const factory = { create: vi.fn((w, h) => {
    const context = surface(w, h);
    return { canvas: context.canvas, context };
  }), destroy: vi.fn() };
  const engine = { setParameters: vi.fn(), recognize: vi.fn(), terminate: vi.fn() };
  const reader = createSourceOcr(async () => engine);
  try {
    const pending = pass === "primary" ? reader.read(page, factory, controller.signal)
      : reader.readBaseline(page, factory, reading, controller.signal);
    const outcome = pending.then(() => undefined, error => error);
    await started.promise;
    controller.abort();
    // Drain the abort handlers while the renderer is deliberately still pending.
    await setImmediate();
    const destroyedEarly = factory.destroy.mock.calls.length;
    render.reject(new Error("Renderer released the canvas"));
    expect(await outcome).toBe(controller.signal.reason);
    expect(cancel).toHaveBeenCalledOnce();
    expect(destroyedEarly).toBe(0);
    expect(factory.destroy).toHaveBeenCalledOnce();
    expect(factory.destroy.mock.calls[0][0]).toBe(factory.create.mock.results[0].value);
    expect(engine.recognize).not.toHaveBeenCalled();
  } finally { await reader.close(); }
  expect(engine.terminate).toHaveBeenCalledOnce();
});

it("uses one worker for primary and comparison reads and releases the raster on cancellation", async () => {
  const page = fakePage(50, 50), factory = { create: vi.fn((w, h) => {
    const context = surface(w, h); return { canvas: context.canvas, context };
  }), destroy: vi.fn() };
  const controller = new AbortController();
  const engine = { setParameters: vi.fn(), terminate: vi.fn(), recognize: vi.fn()
    .mockResolvedValueOnce({ data: { blocks: [] } })
    .mockImplementationOnce(() => { controller.abort(); return new Promise(() => {}); }) };
  const worker = vi.fn(async () => engine), reader = createSourceOcr(worker);
  try {
    await reader.read(page, factory, controller.signal);
    await expect(reader.readBaseline(page, factory, reading, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  } finally { await reader.close(); }
  expect(factory.create.mock.calls).toEqual([[150, 150], [100, 100]]);
  expect(factory.destroy).toHaveBeenCalledTimes(2);
  expect(worker).toHaveBeenCalledTimes(1); expect(engine.terminate).toHaveBeenCalledTimes(1);
  expect(engine.recognize.mock.calls.map(call => call[1])).toEqual([{}, {}]);
});

// A long vertical text row on a rotated page cannot register with the
// verifier. Use the same limit after mode-3 height quantization.
it("skips the second render when a vertical row cannot register with the verifier", async () => {
  const page = fakePage(612, 792, 90), worker = vi.fn(), factory = { create: vi.fn() };
  const reader = createSourceOcr(worker);
  const vertical = { text: "Rotated record", lines: [{ x: .4, y: .1, width: .02, height: .65 }] };
  const onStart = vi.fn();
  expect(await reader.readBaseline(page, factory, vertical, undefined, onStart)).toBeUndefined();
  expect(onStart).not.toHaveBeenCalled();
  expect(factory.create).not.toHaveBeenCalled(); expect(worker).not.toHaveBeenCalled();
  await reader.close();
});

// A failed optional capture must preserve the primary reading. Once pixels
// have been read, comparison and encoding errors must still reach the caller.
it("keeps the successful primary read when optional capture fails", async () => {
  const ctx = surface(150, 150), page = fakePage(50, 50);
  const factory = { create: () => ({ context: ctx, canvas: ctx.canvas }), destroy: vi.fn() };
  const engine = { setParameters: vi.fn(), terminate: vi.fn(), recognize: vi.fn()
    .mockResolvedValueOnce({ data: { blocks: [{ paragraphs: [{ lines: [{ words: [digit] }] }] }] } })
    .mockRejectedValueOnce(new Error("OCR image could not be read")) };
  const reader = createSourceOcr(async () => engine);
  try {
    expect((await reader.read(page, factory))[0].text).toBe("1");
    expect(await reader.readBaseline(page, factory, reading)).toBeUndefined();
    expect(factory.destroy).toHaveBeenCalledTimes(2);
  } finally { await reader.close(); }
});

it("propagates a baseline encoding failure after capture and releases the surface", async () => {
  const page = fakePage(50, 50);
  const factory = { create: (w, h) => {
    const context = surface(w, h);
    return { canvas: context.canvas, context };
  }, destroy: vi.fn() };
  const engine = { setParameters: vi.fn(), terminate: vi.fn(), recognize: vi.fn().mockResolvedValue({
    data: { blocks: [{ paragraphs: [{ lines: [{ words: [route, number, digit] }] }] }] },
  }) };
  const reader = createSourceOcr(async () => engine);
  const failure = new Error("Fictional baseline encoding failure");
  const encode = vi.spyOn(baselineCodec, "encodeOcrBaseline").mockImplementationOnce(() => { throw failure; });
  try {
    await expect(reader.readBaseline(page, factory, reading)).rejects.toBe(failure);
    expect(encode).toHaveBeenCalledOnce();
    expect(factory.destroy).toHaveBeenCalledOnce();
    const retry = await reader.readBaseline(page, factory, reading);
    expect(retry.words).toMatchObject([{ text: "1", line: 1, inkHash: expect.any(String) }]);
    expect(factory.destroy).toHaveBeenCalledTimes(2);
  } finally {
    encode.mockRestore();
    await reader.close();
  }
});

it("propagates primary capture errors instead of treating the first read as optional", async () => {
  const failure = new Error("Fictional recognition failure"), context = surface(150, 150);
  const factory = { create: () => ({ canvas: context.canvas, context }), destroy: vi.fn() };
  const engine = { setParameters: vi.fn(), terminate: vi.fn(), recognize: vi.fn().mockRejectedValue(failure) };
  const reader = createSourceOcr(async () => engine);
  try {
    await expect(reader.read(fakePage(50, 50), factory)).rejects.toBe(failure);
    expect(factory.destroy).toHaveBeenCalledOnce();
  } finally { await reader.close(); }
});

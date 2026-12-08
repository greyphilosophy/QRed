import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import { expect, it, vi } from "vitest";
import { createPhotoOcrReader } from "./photoOcr.js";
import { comparePageReading } from "./photoReading.js";
import { MAX_TEXT_RETRIES, TEXT_RETRY_MS, TEXT_RETRY_PIXELS } from "./photoOcrRetry.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const pixels = canvas => Buffer.from(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data);
const pack = lines => ({ data: { blocks: [{ paragraphs: [{ lines: lines.map(words => ({ words })) }] }] } });
const word = (text, confidence = 90, bbox = { x0: 100, y0: 100, x1: 300, y1: 130 }) => ({ text, confidence, bbox });
const cropWord = (image, text, confidence = 97) => word(text, confidence,
  { x0: 12, y0: 12, x1: image.width - 12, y1: image.height - 12 });

// Only the worker is controlled here. Candidate planning, retry selection,
// pixel preparation, conflict retention and comparison are production code.
function controlledReader({ lines = [[word("Pending")]], width = 600, height = 800,
  reference = { text: "Settled" }, recognizeCrop = () => [], onParameters = () => {} } = {}) {
  const canvas = createCanvas(width, height), context = canvas.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, width, height);
  context.fillStyle = "#171717";
  for (const line of lines) for (const { bbox: b } of line) context.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
  const canvases = [], calls = [], parameters = {};
  const trackedCanvas = (width, height) => {
    const detail = createCanvas(width, height), assignments = {};
    // Native canvas interprets a zero dimension as its default size. Observe
    // the browser-facing release assignments rather than that adapter detail.
    for (const name of ["width", "height"]) {
      const property = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(detail), name);
      Object.defineProperty(detail, name, { get: () => property.get.call(detail),
        set: value => { assignments[name] = value; property.set.call(detail, value); } });
    }
    canvases.push(assignments); return detail;
  };
  vi.stubGlobal("document", { createElement: name => {
    expect(name).toBe("canvas");
    return trackedCanvas(1, 1);
  } });
  vi.stubGlobal("ImageData", ImageData);
  const engine = {
    setParameters: vi.fn(async next => { Object.assign(parameters, next); await onParameters(next); }),
    terminate: vi.fn().mockResolvedValue(),
    recognize: vi.fn(async (image, options, output) => {
      expect(options).toEqual({});
      expect(output).toEqual({ text: true, blocks: true });
      const call = { image, width: image.width, height: image.height, parameters: { ...parameters }, hash: hash(pixels(image)) };
      calls.push(call);
      return pack(image === canvas ? lines : [await recognizeCrop(image, call, calls.slice(1))]);
    }),
  };
  const factory = vi.fn(async () => engine);
  const reader = createPhotoOcrReader(factory, () => {
    const copy = trackedCanvas(width, height); copy.getContext("2d").drawImage(canvas, 0, 0);
    return { canvas: copy, codes: [], corners: null };
  });
  return { canvas, canvases, calls, engine, factory, reader, reference,
    async read() { return reader.read(canvas, () => {}, reference); },
    close() { reader.dispose(); vi.unstubAllGlobals(); } };
}

// Stronger thresholding can leave an inverse-text line empty.
// Reread the identical original-pixel crop with the page's
// gentler setting, never with expected wording or glyph hints.
// This is only empty-segmentation recovery; nonempty readings
// still use the existing confidence and conflict checks.
it("rereads identical original pixels after empty segmentation and preserves a conflicting first reading", async () => {
  const f = controlledReader({ reference: { text: "Approved" },
    recognizeCrop: (image, call) => call.parameters.thresholding_kfactor === "0.34" ? [] : [cropWord(image, "Settled")] });
  const originalHash = hash(pixels(f.canvas));
  try {
    const reading = await f.read();
    expect(f.calls).toHaveLength(3);
    expect(f.calls[1].parameters).toMatchObject({ tessedit_pageseg_mode: "7", thresholding_method: "2", thresholding_kfactor: "0.34" });
    expect(f.calls[2].parameters).toEqual({ ...f.calls[1].parameters, thresholding_kfactor: "0.2" });
    expect(f.calls[2].hash).toBe(f.calls[1].hash);
    expect(f.calls[2].image).toBe(f.calls[1].image);
    expect(reading.words.map(w => w.text)).toEqual(["Settled"]);
    expect(reading.retryReviews).toEqual([expect.objectContaining({ original: "Pending", observed: "Settled" })]);
    expect(comparePageReading(f.reference.text, reading, f.canvas).status).toBe("differences");
    expect(hash(pixels(f.canvas))).toBe(originalHash);
    expect(f.factory).toHaveBeenCalledTimes(1);
    expect(f.engine.setParameters.mock.calls.slice(-2)).toEqual([
      [{ thresholding_kfactor: "0.34" }], [{ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" }],
    ]);
    expect(f.canvases.every(c => !c.width && !c.height)).toBe(true);
  } finally { f.close(); }
});

it.each([40, 97])("does not add a gentler pass when a crop already has a nonempty reading (confidence %s)", async confidence => {
  const f = controlledReader({ recognizeCrop: image => [cropWord(image, "Other", confidence)] });
  try {
    await f.read();
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].parameters.thresholding_kfactor).toBe("0.34");
  } finally { f.close(); }
});

it("keeps the first reading when an empty crop's recovery is too weak", async () => {
  const f = controlledReader({ recognizeCrop: (image, call) =>
    call.parameters.thresholding_kfactor === "0.34" ? [] : [cropWord(image, "Settled", 40)] });
  try {
    const reading = await f.read();
    expect(f.calls).toHaveLength(3);
    expect(reading.words.map(w => w.text)).toEqual(["Pending"]);
    expect(comparePageReading(f.reference.text, reading, f.canvas).status).toBe("differences");
  } finally { f.close(); }
});

it("keeps an omitted first-pass addition visible for review even when recovery agrees with the reference", async () => {
  const f = controlledReader({ lines: [[
    word("Orientation", 90, { x0: 100, y0: 100, x1: 230, y1: 130 }),
    word("Paid", 88, { x0: 240, y0: 100, x1: 300, y1: 130 }),
  ]], reference: { text: "Orientation" }, recognizeCrop: (image, call) =>
    call.parameters.thresholding_kfactor === "0.34" ? [] : [cropWord(image, "Orientation")] });
  try {
    const reading = await f.read();
    expect(reading.words.map(w => w.text)).toEqual(["Orientation"]);
    expect(reading.retryReviews).toEqual([expect.objectContaining({ original: "Orientation Paid", observed: "Orientation" })]);
    expect(comparePageReading(f.reference.text, reading, f.canvas).status).toBe("uncertain");
  } finally { f.close(); }
});

it("does not reconstruct missing lettering when both readings are empty", async () => {
  const f = controlledReader();
  try {
    const reading = await f.read();
    expect(f.calls).toHaveLength(3);
    expect(reading.words.map(w => w.text)).toEqual(["Pending"]);
    expect(reading.words.some(w => w.text === f.reference.text)).toBe(false);
  } finally { f.close(); }
});

function rows(count, { width = 200, height = 30, gap = 180 } = {}) {
  const names = ["Alder", "Birch", "Cedar", "Dahlia", "Elm", "Fir", "Ginkgo", "Hazel", "Iris", "Juniper", "Kauri", "Larch"];
  return names.slice(0, count).map((text, i) => [word(text, 96,
    { x0: 100, y0: 100 + i * gap, x1: 100 + width, y1: 100 + i * gap + height })]);
}

it("allows at most two empty-crop recoveries in one page", async () => {
  const f = controlledReader({ lines: rows(4), height: 1200, reference: { text: "North South East West" } });
  try {
    const reading = await f.read();
    expect(f.calls.slice(1).filter(c => c.parameters.thresholding_kfactor === "0.2")).toHaveLength(2);
    expect(f.calls.slice(1).filter(c => c.parameters.thresholding_kfactor === "0.34")).toHaveLength(4);
    expect(reading.words).toHaveLength(4);
  } finally { f.close(); }
});

it("charges both readings against the shared crop recognition limit", async () => {
  const f = controlledReader({ lines: rows(12), height: 2400,
    reference: { text: "One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve" } });
  try {
    await f.read();
    expect(f.calls.slice(1)).toHaveLength(MAX_TEXT_RETRIES);
    expect(f.calls.slice(1).filter(c => c.parameters.thresholding_kfactor === "0.2")).toHaveLength(2);
    expect(f.calls.slice(1).filter(c => c.parameters.thresholding_kfactor === "0.34")).toHaveLength(MAX_TEXT_RETRIES - 2);
  } finally { f.close(); }
});

it("charges the second reading's pixels against the shared page budget", async () => {
  const f = controlledReader({ lines: rows(6, { width: 1450, height: 200, gap: 500 }), width: 1600, height: 3600,
    reference: { text: "One Two Three Four Five Six" } });
  try {
    await f.read();
    const crops = f.calls.slice(1), used = crops.reduce((sum, c) => sum + c.width * c.height, 0);
    expect(crops.filter(c => c.parameters.thresholding_kfactor === "0.2")).toHaveLength(2);
    expect(crops.filter(c => c.parameters.thresholding_kfactor === "0.34").length).toBeLessThan(6);
    expect(used).toBeLessThanOrEqual(TEXT_RETRY_PIXELS);
    expect(used + crops[0].width * crops[0].height).toBeGreaterThan(TEXT_RETRY_PIXELS);
  } finally { f.close(); }
});

it.each(["after recognition", "during parameter change"])("does not start recovery when the deadline expires %s", async when => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const f = controlledReader({
    recognizeCrop: () => { if (when === "after recognition") now = TEXT_RETRY_MS; return []; },
    onParameters: next => { if (when === "during parameter change" && Object.keys(next).length === 1 && next.thresholding_kfactor === "0.2") now = TEXT_RETRY_MS; },
  });
  try {
    await f.read();
    expect(f.calls).toHaveLength(2);
    expect(f.engine.setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" });
  } finally { clock.mockRestore(); f.close(); }
});

it("restores normal parameters and releases crop pixels when recovery fails", async () => {
  const f = controlledReader({ recognizeCrop: (_image, call) => {
    if (call.parameters.thresholding_kfactor === "0.2") throw new Error("Recovery failed");
    return [];
  } });
  try {
    await expect(f.read()).rejects.toThrow("Recovery failed");
    expect(f.engine.setParameters.mock.calls.slice(-2)).toEqual([
      [{ thresholding_kfactor: "0.34" }], [{ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" }],
    ]);
    expect(f.canvases.every(c => !c.width && !c.height)).toBe(true);
  } finally { f.close(); }
});

it("does not publish a recovery which finishes after cancellation", async () => {
  let finish;
  const f = controlledReader({ recognizeCrop: (_image, call) =>
    call.parameters.thresholding_kfactor === "0.34" ? [] : new Promise(resolve => { finish = resolve; }) });
  try {
    const pending = f.read();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    f.reader.dispose(); finish([word("Settled")]);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(f.engine.terminate).toHaveBeenCalledTimes(1);
    expect(f.canvases.every(c => !c.width && !c.height)).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});

// Parameter restoration also yields. Cancellation can arrive after the
// last recognition, including when the retry deadline has just expired.
it.each(["gentler switch", "stronger crop restoration", "page defaults restoration"])(
  "does not publish a reading cancelled during %s", async phase => {
    let now = 0, f, parameterCallsAtCancellation;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    f = controlledReader({ onParameters: next => {
      const keys = Object.keys(next);
      const cancel = phase === "gentler switch" ? keys.length === 1 && next.thresholding_kfactor === "0.2"
        : phase === "stronger crop restoration" ? keys.length === 1 && next.thresholding_kfactor === "0.34"
          : keys.length === 2 && next.tessedit_pageseg_mode === "3";
      if (!cancel) return;
      // Expiring the deadline during the gentler switch skips recognize(),
      // so its usual abort check cannot protect publication of the result.
      if (phase === "gentler switch") now = TEXT_RETRY_MS;
      parameterCallsAtCancellation = f.engine.setParameters.mock.calls.length;
      f.reader.dispose();
    } });
    try {
      await expect(f.read()).rejects.toMatchObject({ name: "AbortError" });
      expect(f.calls).toHaveLength(phase === "gentler switch" ? 2 : 3);
      expect(f.engine.setParameters).toHaveBeenCalledTimes(parameterCallsAtCancellation);
      expect(f.engine.terminate).toHaveBeenCalledTimes(1);
      expect(f.canvases.every(c => !c.width && !c.height)).toBe(true);
    } finally { clock.mockRestore(); f.close(); }
  });

const fixtureRoot = new URL("../../../tests/fixtures/ocr-empty-crop/", import.meta.url);
const fixture = JSON.parse(readFileSync(new URL("reference.json", fixtureRoot), "utf8"));

it.each([...fixture.cases, { ...fixture.cases[0], variant: "banner-deleted" }])("reads the low-resolution banner and preserves alterations with real offline LSTM ($variant)", async entry => {
  const file = readFileSync(new URL(entry.file, fixtureRoot));
  expect(hash(file)).toBe(entry.imageSha256);
  const image = await loadImage(file), canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  if (entry.variant === "banner-deleted") {
    // A deliberate pixel alteration retaining the same independent reference.
    // The erased banner must stay missing, including after the gentler retry.
    const context = canvas.getContext("2d");
    context.fillStyle = "white"; context.fillRect(95, 580, 1010, 120);
  }
  const before = hash(pixels(canvas));
  const langPath = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  const calls = [], parameters = {};
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("ImageData", ImageData);
  const reader = createPhotoOcrReader(async (language, mode, options) => {
    expect(language).toBe("eng"); expect(mode).toBe(1);
    const engine = await createWorker(language, mode, { langPath, cacheMethod: "none", logger: options.logger });
    const setParameters = engine.setParameters, recognize = engine.recognize;
    engine.setParameters = async next => {
      expect(Object.keys(next).every(key => ["tessedit_pageseg_mode", "thresholding_method", "thresholding_kfactor"].includes(key))).toBe(true);
      Object.assign(parameters, next); return setParameters(next);
    };
    engine.recognize = async (input, options, output) => {
      expect(options).toEqual({}); expect(output).toEqual({ text: true, blocks: true });
      const inputHash = hash(pixels(input)), params = { ...parameters };
      const result = await recognize(input.toBuffer("image/png"), options, output);
      expect(hash(pixels(input))).toBe(inputHash);
      calls.push({ inputHash, parameters: params, text: result.data.text });
      return result;
    };
    return engine;
  }, async input => {
    const copy = createCanvas(input.width, input.height); copy.getContext("2d").drawImage(input, 0, 0);
    return { canvas: copy, codes: [], corners: null };
  });
  try {
    const reading = await reader.read(canvas, () => {}, fixture.reference);
    const comparison = comparePageReading(fixture.reference.text, reading, canvas, fixture.reference.evidence, { pageNumber: 1 });
    const banner = reading.words.filter(w => w.bbox.y0 < 675 && w.bbox.y1 > 620).map(w => w.text).join(" ");
    if (entry.variant === "banner-deleted") {
      expect(banner).not.toMatch(/Orientation|Complete/);
      const missing = comparison.differences.find(d => /Orientation Complete/.test(d.expected));
      expect(missing).toBeTruthy();
      expect(missing.observed).toBe("");
      expect(missing.boxes.some(b => b.y0 < 675 && b.y1 > 620)).toBe(true);
    } else if (entry.variant === "status-altered") {
      expect(banner).toMatch(/\bOrientation Incomplete\b/);
      expect(comparison.differences.some(d => /Complete/.test(d.expected) && /Incomplete/.test(d.observed))).toBe(true);
    } else {
      expect(banner).toMatch(/\bOrientation Complete\b/);
      expect(comparison.differences.some(d => /Orientation|Complete/.test(d.expected + " " + d.observed))).toBe(false);
    }
    if (entry.variant === "year-7-to-2") {
      expect(comparison.differences.some(d => /2037/.test(d.expected) && /2032/.test(d.observed))).toBe(true);
    }
    if (entry.variant === "unchanged") {
      const strong = calls.filter(c => c.parameters.tessedit_pageseg_mode === "7" && c.parameters.thresholding_kfactor === "0.34");
      // The upgraded native canvas yields different resampling pixels. Both
      // immediate independent recognition and empty-crop recovery are valid.
      // A separate mandatory real-engine test below pins the old empty crop.
      expect(strong.some(c => /Orientation Complete/.test(c.text) ||
        (!c.text.trim() && calls.some(next => next.inputHash === c.inputHash &&
          next.parameters.tessedit_pageseg_mode === "7" && next.parameters.thresholding_kfactor === "0.2" &&
          /Orientation Complete/.test(next.text))))).toBe(true);
    }
    expect(hash(pixels(canvas))).toBe(before);
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
}, 30000);

it("independently reproduces the original empty strong-threshold crop and its gentler reading on frozen pixels", async () => {
  const evidence = fixture.emptyCrop;
  const bytes = readFileSync(new URL(evidence.file, fixtureRoot));
  expect(hash(bytes)).toBe(evidence.imageSha256);
  const image = await loadImage(bytes);
  expect([image.width, image.height]).toEqual([evidence.width, evidence.height]);
  const langPath = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  const engine = await createWorker("eng", 1, { langPath, cacheMethod: "none" });
  try {
    await engine.setParameters({ tessedit_pageseg_mode: "7", thresholding_method: "2", thresholding_kfactor: "0.34" });
    const strong = await engine.recognize(bytes, {}, { text: true, blocks: true });
    expect(strong.data.text.trim()).toBe("");
    await engine.setParameters({ thresholding_kfactor: "0.2" });
    const gentle = await engine.recognize(bytes, {}, { text: true, blocks: true });
    expect(gentle.data.text.trim()).toBe("Orientation Complete");
    expect(hash(bytes)).toBe(evidence.imageSha256);
  } finally { await engine.terminate(); }
}, 30000);

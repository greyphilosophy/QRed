import { expect, it, vi } from "vitest";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";
import { createPhotoOcrReader } from "./photoOcr.js";

function worker() {
  return { setParameters: vi.fn().mockResolvedValue(), terminate: vi.fn().mockResolvedValue(),
    recognize: vi.fn().mockResolvedValue({ data: { blocks: [{ paragraphs: [{ lines: [{ words: [
      { text: "Read", confidence: 96, bbox: { x0: 1, x1: 20, y0: 2, y1: 15 }, extraEngineState: true },
    ] }] }] }] } }) };
}
it("uses only local versioned assets and extracts bounded word data from the real engine output format", async () => {
  const engine = worker(), factory = vi.fn().mockResolvedValue(engine);
  const reader = createPhotoOcrReader(factory, () => ({ canvas: {}, codes: [] }));
  await reader.prepare();
  const image = { width: 30, height: 20 };
  expect((await reader.read(image)).words).toEqual([{ text: "Read", confidence: 96, bbox: { x0: 1, x1: 20, y0: 2, y1: 15 }, lineId: "1:0:0:0" }]);
  expect(factory).toHaveBeenCalledTimes(1);
  expect(factory).toHaveBeenCalledWith("eng", 1, expect.objectContaining({
    workerPath: "/ocr/v1/worker.min.js", corePath: "/ocr/v1", langPath: "/ocr/v1", cacheMethod: "none",
  }));
  expect(engine.setParameters).toHaveBeenCalledWith({ tessedit_pageseg_mode: "3", thresholding_method: "2", thresholding_kfactor: "0.2" });
  expect(engine.recognize).toHaveBeenCalledWith(image, {}, { text: true, blocks: true });
  reader.dispose();
  expect(engine.terminate).toHaveBeenCalledTimes(1);
});
it("terminates a worker which finishes loading after cancellation", async () => {
  let resolve;
  const engine = worker(), reader = createPhotoOcrReader(() => new Promise(done => { resolve = done; }));
  const loading = reader.prepare();
  reader.dispose();
  resolve(engine);
  await expect(loading).rejects.toThrow(/cancelled/);
  expect(engine.terminate).toHaveBeenCalledTimes(1);
});

// The worker exists before its initial OCR parameters settle. A read that
// joins a warm-up must wait for those settings, including on cancellation.
it("shares pending OCR settings with a read that joins initialization", async () => {
  const engine = worker(), settings = Promise.withResolvers();
  engine.setParameters.mockReturnValueOnce(settings.promise);
  const reader = createPhotoOcrReader(async () => engine, () => ({ canvas: {}, codes: [] }));
  try {
    const loading = reader.prepare();
    await vi.waitFor(() => expect(engine.setParameters).toHaveBeenCalledOnce());
    const reading = reader.read({ width: 30, height: 20 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(engine.recognize).not.toHaveBeenCalled();
    settings.resolve();
    await loading;
    expect((await reading).words[0].text).toBe("Read");
    expect(engine.setParameters).toHaveBeenCalledOnce();
  } finally { settings.resolve(); reader.dispose(); }
});

// Disposal can happen before the per-read abort controller exists, even
// when the engine is already warm. Never prepare pixels or start recognition
// with that stale worker, and leave the replacement reader usable.
it.each(["initial settings", "warm worker"])("rejects a read disposed during %s", async phase => {
  const old = worker(), fresh = worker(), settings = Promise.withResolvers();
  const factory = vi.fn().mockResolvedValueOnce(old).mockResolvedValueOnce(fresh);
  const prepare = vi.fn(() => ({ canvas: {}, codes: [] })), progress = vi.fn();
  const reader = createPhotoOcrReader(factory, prepare), canvas = { width: 30, height: 20 };
  try {
    if (phase === "warm worker") await reader.prepare();
    else old.setParameters.mockReturnValueOnce(settings.promise);
    const reading = reader.read(canvas, progress);
    if (phase === "initial settings") await vi.waitFor(() => expect(old.setParameters).toHaveBeenCalledOnce());
    const loading = phase === "initial settings" ? reader.prepare() : null;
    reader.dispose();
    settings.resolve();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    if (phase === "initial settings") await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(old.recognize).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalled();
    expect((await reader.read(canvas)).words[0].text).toBe("Read");
    expect(fresh.recognize).toHaveBeenCalledOnce();
  } finally { settings.resolve(); reader.dispose(); }
});

it("aborts concurrent preparation and releases a copy delivered after the reader is disposed", async () => {
  let finishPreparation, signal;
  const engine = worker(), copy = { width: 100, height: 200 };
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), (_, options) => {
    signal = options.signal;
    return new Promise(resolve => { finishPreparation = resolve; });
  });
  const read = reader.read({ width: 100, height: 200 });
  await vi.waitFor(() => expect(finishPreparation).toBeTypeOf("function"));
  reader.dispose();
  expect(signal.aborted).toBe(true);
  finishPreparation({ canvas: copy, codes: [] });
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
  expect(copy).toEqual({ width: 0, height: 0 });
});
it("retries initialization after a failed load", async () => {
  const factory = vi.fn().mockRejectedValueOnce(new Error("Missing language")).mockResolvedValue(worker());
  const reader = createPhotoOcrReader(factory, () => ({ canvas: {}, codes: [] }));
  await expect(reader.prepare()).rejects.toThrow("Missing language");
  await reader.prepare();
  expect(factory).toHaveBeenCalledTimes(2);
  reader.dispose();
});
// Contrast filtering can lose pale writing. Read the original first and
// label a fallback so it cannot pass for an unassisted original reading.
it("labels the contrast fallback and releases its pixels after recognition", async () => {
  const engine = worker();
  engine.recognize.mockResolvedValueOnce({ data: { blocks: [] } });
  const copy = { width: 100, height: 200 };
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), () => ({ canvas: copy, codes: [] }));
  const source = { width: 100, height: 200 };
  const result = await reader.read(source);
  expect(engine.recognize.mock.calls[0][0]).toBe(source);
  expect(engine.recognize.mock.calls[1][0]).toBe(copy);
  expect(result.contrastAssisted).toBe(true);
  expect(result.words[0].text).toBe("Read");
  expect(engine.recognize).toHaveBeenCalledTimes(2);
  expect(copy).toEqual({ width: 0, height: 0 });
  reader.dispose();
});

// Only the first whole-page reading has a useful percentage. Recovery
// and caption passes are additional work, not a restart of page progress.
it("reports first-pass recognition progress without restarting it for a recovery pass", async () => {
  let logger;
  const engine = worker(), progress = vi.fn();
  engine.recognize.mockImplementationOnce(async () => {
    logger({ status: "recognizing text", progress: .03 });
    return { data: { blocks: [] } };
  }).mockImplementationOnce(async () => {
    logger({ status: "recognizing text", progress: .1 });
    return { data: { blocks: [] } };
  });
  const reader = createPhotoOcrReader((...args) => {
    logger = args[2].logger;
    return Promise.resolve(engine);
  }, () => ({ canvas: {}, codes: [] }));
  await reader.read({ width: 100, height: 200 }, progress);
  expect(progress.mock.calls.map(([event]) => event)).toEqual([
    { status: "recognizing text", progress: .03 }, { status: "processing" }, { status: "processing" },
  ]);
  reader.dispose();
});
it("preserves readings from the original instead of replacing them with a cleaner-looking copy", async () => {
  const engine = worker(), copy = { width: 100, height: 200 };
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), () => ({ canvas: copy, codes: [] }));
  const result = await reader.read({ width: 100, height: 200 });
  expect(result.contrastAssisted).toBe(false);
  expect(engine.recognize).toHaveBeenCalledTimes(1);
  expect(copy.width).toBe(0);
  reader.dispose();
});
// Preserve every original word outside the newly read caption.
// In particular, never drop a nearby addition the crop missed.
it("independently enlarges a misread caption while preserving a nearby added word", async () => {
  const word = (text, x0, y0, x1) => ({ text, confidence: 95, bbox: { x0, y0, x1, y1: y0 + 12 } });
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  const original = [word("Friday", 10, 10, 60), word(">", 170, 280, 180), word("2", 90, 280, 100), word("Paid", 190, 280, 210)];
  const caption = [word("Verify", 16, 16, 76), word("at", 86, 16, 106), word("qred.org", 116, 16, 196)];
  const engine = worker();
  engine.recognize.mockResolvedValueOnce(pack(original)).mockResolvedValueOnce(pack(caption));
  const copies = [];
  vi.stubGlobal("document", { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }) };
    copies.push(canvas); return canvas;
  } });
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), () => ({ canvas: {},
    codes: [{ x0: 100, y0: 200, x1: 160, y1: 260 }] }));
  try {
    const result = await reader.read({ width: 600, height: 800 });
    expect(result.words.map(word => word.text)).toEqual(["Friday", "Verify", "at", "qred.org", "Paid"]);
    expect(result.words[1].bbox.x0).toBe(90);
    expect(engine.recognize).toHaveBeenCalledTimes(2);
    expect(engine.setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: "3" });
    expect(copies.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

it.each(["recognition failure", "disposal"])("releases caption crops after %s and restores only a live worker", async outcome => {
  const word = (text, x0, y0, x1) => ({ text, confidence: 95, bbox: { x0, y0, x1, y1: y0 + 12 } });
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  const original = [word("Friday", 10, 10, 60), word(">", 170, 280, 180), word("2", 90, 280, 100)];
  const caption = [word("Verify", 16, 16, 76), word("at", 86, 16, 106), word("qred.org", 116, 16, 196)];
  const engine = worker(), copies = [], prepared = { width: 600, height: 800 };
  let finishCaption;
  engine.recognize.mockResolvedValueOnce(pack(original));
  if (outcome === "recognition failure") engine.recognize.mockRejectedValueOnce(new Error("Caption recognition failed"));
  else engine.recognize.mockImplementationOnce(() => new Promise(resolve => { finishCaption = resolve; }));
  vi.stubGlobal("document", { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }) };
    copies.push(canvas); return canvas;
  } });
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), () => ({ canvas: prepared,
    codes: [{ x0: 100, y0: 200, x1: 160, y1: 260 }] }));
  try {
    const reading = reader.read({ width: 600, height: 800 });
    if (outcome === "disposal") {
      await vi.waitFor(() => expect(finishCaption).toBeTypeOf("function"));
      reader.dispose();
      finishCaption(pack(caption));
      await expect(reading).rejects.toMatchObject({ name: "AbortError" });
      // A late caption must not publish words or send a page-mode reset to
      // the worker the reader already terminated.
      expect(engine.setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: "7" });
      expect(engine.terminate).toHaveBeenCalledOnce();
    } else {
      await expect(reading).rejects.toThrow("Caption recognition failed");
      expect(engine.setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: "3" });
    }
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ width: 0, height: 0 });
    expect(prepared).toEqual({ width: 0, height: 0 });
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

function retryFixture(initial = { text: "TotaI", confidence: 40, bbox: { x0: 100, y0: 200, x1: 200, y1: 230 } }) {
  const engine = worker(), copies = [], urls = { createObjectURL: vi.fn(() => "blob:retained-photo"), revokeObjectURL: vi.fn() };
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  engine.recognize.mockResolvedValueOnce(pack([initial]));
  let decoded;
  vi.stubGlobal("URL", urls);
  vi.stubGlobal("Image", class {
    naturalWidth = 2000; naturalHeight = 2800;
    constructor() { decoded = this; }
    decode() { return Promise.resolve(); }
  });
  vi.stubGlobal("document", { createElement: () => {
    const drawImage = vi.fn(), canvas = { width: 0, height: 0, getContext: () => ({ drawImage }), drawImage };
    copies.push(canvas); return canvas;
  } });
  const prepared = { width: 1000, height: 1400 };
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), () => ({ canvas: prepared, codes: [] }));
  return { engine, pack, initial, copies, urls, prepared, reader, decoded: () => decoded,
    input: { width: 1000, height: 1400 }, reference: { text: "Total", file: { type: "image/png", size: 1000 } } };
}

// A complete isolated date retains the original word's page location.
it("rereads a disputed date from enlarged contrast-adjusted pixels without supplying the signed digits to OCR", async () => {
  const bbox = { x0: 100, y0: 200, x1: 190, y1: 220 };
  const f = retryFixture({ text: "03-14-29", confidence: 51, bbox });
  const canvases = [];
  vi.stubGlobal("document", { createElement: () => {
    const context = { drawImage: vi.fn(), putImageData: vi.fn(), fillRect: vi.fn(), getImageData: (_x, _y, w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = data[i + 1] = data[i + 2] = i % 16 === 0 ? 90 : 180;
        data[i + 3] = 255;
      }
      return { data };
    } };
    const canvas = { width: 0, height: 0, getContext: () => context, context };
    canvases.push(canvas);
    return canvas;
  } });
  f.engine.recognize.mockImplementationOnce(async (detail, options) => {
    expect(options).toEqual({});
    expect([detail.width, detail.height]).toEqual([328, 112]);
    return f.pack([{ text: "03-14-27", confidence: 93, bbox: { x0: 14, y0: 14, x1: 300, y1: 92 } }]);
  });
  try {
    // Use a third signed value. A confident independent reading still wins
    // and the mismatch remains visible when it differs from the signed date.
    const read = await f.reader.read(f.input, () => {}, { ...f.reference, text: "03-14-25" });
    expect(read.words[0]).toMatchObject({ text: "03-14-27", bbox });
    expect(read.retryReviews[0]).toMatchObject({ original: "03-14-29", observed: "03-14-27", signedDate: "03-14-25" });
    expect(canvases[0].context.drawImage).toHaveBeenCalledWith(f.input, 95, 196, 100, 28, 0, 0, 100, 28);
    const { data } = canvases[0].context.putImageData.mock.calls[0][0];
    expect(data[0]).toBe(79);
    expect(data[4]).toBe(255);
    expect(canvases[1].context.drawImage).toHaveBeenCalledWith(canvases[0], 14, 14, 300, 84);
    expect(f.urls.createObjectURL).not.toHaveBeenCalled();
    expect(canvases.every(c => !c.width && !c.height)).toBe(true);
    expect(f.engine.setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" });
  } finally { f.reader.dispose(); vi.unstubAllGlobals(); }
});

// Only a single complete date with observed bounds may replace the isolated
// word; extra crop text or an unlocated reading must leave the first reading.
it.each(["multiple words", "missing bounds"])("keeps the original date when its crop returns %s", async shape => {
  const canvas = createCanvas(1000, 1400), context = canvas.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "black";
  for (const x of [102, 114, 126, 138, 150, 162, 174, 186]) context.fillRect(x, 202, 3, 16);
  const bbox = { x0: 100, y0: 200, x1: 190, y1: 220 };
  const original = { text: "03-14-29", confidence: 51, bbox };
  const reread = { text: "03-14-27", confidence: 96, bbox: { x0: 14, y0: 14, x1: 300, y1: 92 } };
  const cropWords = shape === "multiple words"
    ? [reread, { text: "VOID", confidence: 96, bbox: { x0: 300, y0: 14, x1: 320, y1: 92 } }]
    : [{ text: reread.text, confidence: reread.confidence }];
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  const engine = worker();
  engine.recognize.mockResolvedValueOnce(pack([original])).mockResolvedValueOnce(pack(cropWords));
  const copies = [];
  vi.stubGlobal("document", { createElement: () => {
    const copy = createCanvas(1, 1); copies.push(copy); return copy;
  } });
  const reader = createPhotoOcrReader(async () => engine,
    async () => ({ canvas: createCanvas(1, 1), codes: [] }));
  try {
    const reading = await reader.read(canvas, () => {}, { text: "03-14-25" });
    expect(engine.recognize).toHaveBeenCalledTimes(2);
    expect(reading.words).toEqual([{ ...original, lineId: "1:0:0:0" }]);
    expect(reading.retryReviews).toEqual([]);
    expect(copies.length).toBeGreaterThan(0);
    expect(copies.every(copy => copy.width === 0 && copy.height === 0)).toBe(true);
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

it.each(["2", "3"])("rereads an isolated value and locates the remaining findings on the original page (%s)", async lastDigit => {
  const photo = createCanvas(400, 400), ctx = photo.getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, 400, 400);
  ctx.fillStyle = "black";
  for (const y of [108, 117]) ctx.fillRect(105, y, 3, 3);
  for (const x of [128, 151, 180]) ctx.fillRect(x, 103, 7, 20);
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  const word = (text, x0, y0, x1, y1, confidence = 98) => ({ text, bbox: { x0, y0, x1, y1 }, confidence });
  // The whole-page engine grouped two rows. Its line box is too tall to retry.
  const engine = worker();
  engine.recognize.mockResolvedValueOnce(pack([
    word("Page", 12, 103, 52, 123), word("‘dof", 102, 103, 190, 123, 32), word("End", 10, 200, 52, 220),
  ])).mockImplementationOnce(async (crop, options) => {
    expect(options).toEqual({});
    // Read the three separated ink groups in the prepared crop.
    const xRuns = [], y = Math.round(crop.height / 2);
    const pixels = crop.getContext("2d").getImageData(0, y, crop.width, 1).data;
    for (let x = 0; x < crop.width; x++) {
      if (pixels[4 * x] > 96) continue;
      if (xRuns.at(-1)?.[1] === x) xRuns.at(-1)[1] = x + 1;
      else xRuns.push([x, x + 1]);
    }
    expect(xRuns).toHaveLength(3);
    return pack(xRuns.map(([left, right], i) => word(["1", "of", lastDigit][i], left, y - 3, right, y + 3)));
  });
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("ImageData", ImageData);
  const reader = createPhotoOcrReader(async () => engine, () => ({ canvas: {}, codes: [] }));
  try {
    const signed = "Page :1 of 2 End", read = await reader.read(photo, () => {}, { text: signed });
    expect(engine.recognize).toHaveBeenCalledTimes(2);
    const findings = createReviewItems(comparePageReading(signed, read, photo));
    expect(findings.some(item => item.difference.expected === ":")).toBe(false);
    const mark = read.words.find(w => w.precedingSeparatorBox).precedingSeparatorBox;
    expect(Math.abs(mark.x0 - 105)).toBeLessThan(1);
    expect(Math.abs(mark.y0 - 108)).toBeLessThan(1);
    expect(Math.abs(mark.x1 - 108)).toBeLessThan(1);
    expect(Math.abs(mark.y1 - 120)).toBeLessThan(1);
    const number = findings.find(item => item.difference.expected === "2");
    if (lastDigit === "2") expect(findings).toHaveLength(0);
    else {
      expect(number.difference.observed).toBe("3");
      expect(Math.abs(number.difference.boxes[0].x0 - 180)).toBeLessThan(1);
    }
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

it("rereads native-resolution pixels independently, maps the crop back, and releases every temporary image", async () => {
  const f = retryFixture();
  f.engine.recognize.mockImplementationOnce(async image => f.pack([{ text: "Total", confidence: 96,
    bbox: { x0: image.width / 4, y0: image.height / 4, x1: image.width * .75, y1: image.height * .75 } }]));
  try {
    const result = await f.reader.read(f.input, () => {}, f.reference);
    expect(result.words[0]).toMatchObject({ text: "Total", confidence: 96,
      bbox: { x0: 122.5, y0: 205, x1: 177.5, y1: 225 } });
    expect(result.retryReviews).toEqual([]);
    expect(f.copies[0].drawImage).toHaveBeenCalledWith(f.decoded(), 190, 390, 220, 80, 0, 0, 220, 80);
    expect(f.engine.recognize.mock.calls.every(([, options, output]) =>
      Object.keys(options).length === 0 && output.text === true && output.blocks === true)).toBe(true);
    expect(f.engine.setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" });
    expect(f.urls.revokeObjectURL).toHaveBeenCalledWith("blob:retained-photo");
    expect(f.decoded().src).toBe("");
    expect([...f.copies, f.prepared].every(c => c.width === 0 && c.height === 0)).toBe(true);
  } finally { f.reader.dispose(); vi.unstubAllGlobals(); }
});

function pageRereadFixture({ native = false } = {}) {
  const first = "Invoice total payable by next Friday".split(" ").map((text, i) => ({
    text, confidence: 40, bbox: { x0: 10 + i * 20, y0: 10, x1: 28 + i * 20, y1: 25 },
  }));
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  const engine = worker();
  const copies = [];
  vi.stubGlobal("document", { createElement: () => {
    if (native) return createCanvas(1, 1);
    const copy = { width: 0, height: 0, getContext: () => Object.fromEntries(
      ["fillRect", "beginPath", "moveTo", "lineTo", "closePath", "clip", "drawImage"].map(key => [key, vi.fn()])) };
    copies.push(copy); return copy;
  } });
  const prepared = native ? createCanvas(200, 100) : { width: 200, height: 100 };
  const reader = createPhotoOcrReader(() => Promise.resolve(engine), () => ({ canvas: prepared, codes: [],
    corners: [{x:0,y:0},{x:200,y:0},{x:200,y:100},{x:0,y:100}] }));
  return { first, pack, engine, copies, reader, prepared };
}

it.each([true, false])("bounds a poor-page reread and retains the original when selected (%s)", async better => {
  const { first, pack, engine, copies, reader } = pageRereadFixture();
  const second = better ? first.map(w => ({ ...w, confidence: 96, text: w.text === "Friday" ? "Monday" : w.text })) : [first[0]];
  engine.recognize.mockResolvedValueOnce(pack(first)).mockResolvedValueOnce(pack(second));
  try {
    const reading = await reader.read({ width: 200, height: 100 });
    expect(engine.recognize).toHaveBeenCalledTimes(2);
    expect(reading.words.map(w => w.text)).toEqual((better ? second : first).map(w => w.text));
    expect(reading.contrastAssisted).toBe(better);
    expect(reading.originalReading?.map(w => w.text)).toEqual(better ? first.map(w => w.text) : undefined);
    expect(copies.every(c => c.width === 0 && c.height === 0)).toBe(true);
    expect(engine.setParameters).toHaveBeenLastCalledWith({ thresholding_kfactor: "0.2" });
    expect(engine.recognize.mock.calls.every(([, options]) => Object.keys(options).length === 0)).toBe(true);
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

// Disposal can land while the stronger threshold is being set or while
// recognition is running. Do not start new work on the terminated engine
// or publish stale progress when it eventually answers.
it.each(["threshold", "recognition"])("stops a page reread cancelled during %s", async phase => {
  const { first, pack, engine, copies, reader, prepared } = pageRereadFixture();
  const progress = vi.fn(), pending = Promise.withResolvers();
  engine.recognize.mockResolvedValueOnce(pack(first)).mockImplementationOnce(() => pending.promise);
  engine.setParameters.mockImplementation(async parameters => {
    if (phase === "threshold" && !parameters.tessedit_pageseg_mode) await pending.promise;
  });
  try {
    const reading = reader.read({ width: 200, height: 100 }, progress);
    await vi.waitFor(() => expect(engine.setParameters).toHaveBeenCalledTimes(2));
    const calls = phase === "threshold" ? 1 : 2;
    expect(engine.recognize).toHaveBeenCalledTimes(calls);
    expect(progress).toHaveBeenCalledWith({ status: "processing" });
    progress.mockClear();
    reader.dispose();
    pending.resolve(pack(first));
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.terminate).toHaveBeenCalledOnce();
    expect(engine.recognize).toHaveBeenCalledTimes(calls);
    expect(progress).not.toHaveBeenCalled();
    expect(engine.setParameters).toHaveBeenLastCalledWith({ thresholding_kfactor: "0.34" });
    expect(copies).toHaveLength(1);
    for (const canvas of [prepared, ...copies]) expect([canvas.width, canvas.height]).toEqual([0, 0]);
  } finally { pending.resolve(pack(first)); reader.dispose(); vi.unstubAllGlobals(); }
});

// Never supply signed wording to the engine. Choose a stronger-threshold
// reread by recognition quality alone. Even when it agrees with
// the signed wording, keep a pale addition from the original in review.
it("keeps an omitted VOID localized when stronger thresholding matches the reference", async () => {
  const { first, pack, engine, reader, prepared } = pageRereadFixture({ native: true });
  const text = first.map(word => word.text).join(" ");
  const addition = { text: "VOID", confidence: 38, bbox: { x0: 140, y0: 10, x1: 178, y1: 25 } };
  const canvas = createCanvas(200, 100);
  const evidence = { width: 200, height: 100, text, layout: { mode: 3,
    lines: [{ x: .05, y: .1, width: .55, height: .15 }] } };
  // The addition is outside the signed line. Neither pass may mask it.
  for (const image of [canvas, prepared]) {
    const context = image.getContext("2d");
    context.fillStyle = "rgb(200, 200, 200)";
    context.fillRect(140, 10, 38, 15);
  }
  engine.recognize.mockImplementation(async image => {
    expect([...image.getContext("2d").getImageData(140, 10, 1, 1).data]).toEqual([200, 200, 200, 255]);
    return image === canvas ? pack([...first, addition]) : pack(first.map(word => ({ ...word, confidence: 96 })));
  });
  try {
    const reading = await reader.read(canvas, () => {}, { text, evidence });
    expect(engine.recognize).toHaveBeenCalledTimes(2);
    for (const [, options, output] of engine.recognize.mock.calls) {
      expect(options).toEqual({});
      expect(output).toEqual({ text: true, blocks: true });
    }
    expect(reading.contrastAssisted).toBe(true);
    expect(reading.words.map(word => word.text).join(" ")).toBe(text);
    const comparison = comparePageReading(text, reading, canvas, evidence);
    expect(comparison.status).toBe("uncertain");
    expect(createReviewItems(comparison)).toContainEqual(expect.objectContaining({
      source: "original", difference: expect.objectContaining({ expected: "", observed: "VOID", boxes: [addition.bbox] }),
    }));
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

it("selects a clearer changed year even when the first pass agrees with the signed year", async () => {
  const { first, pack, engine, reader } = pageRereadFixture();
  const line = "Record year for fictional application 2037".split(" ").map((text, i) => ({ ...first[i], text }));
  const text = line.map(word => word.text).join(" ");
  const changed = line.map(word => ({ ...word, confidence: 96, text: word.text === "2037" ? "2032" : word.text }));
  engine.recognize.mockResolvedValueOnce(pack(line)).mockResolvedValueOnce(pack(changed));
  const canvas = createCanvas(200, 100);
  try {
    const reading = await reader.read(canvas, () => {}, { text });
    expect(reading.words.at(-1).text).toBe("2032");
    expect(reading.originalReading.at(-1).text).toBe("2037");
    const comparison = comparePageReading(text, reading, canvas);
    expect(comparison.status).toBe("differences");
    expect(comparison.differences).toContainEqual(expect.objectContaining({ expected: "2037", observed: "2032" }));
  } finally { reader.dispose(); vi.unstubAllGlobals(); }
});

it("cancels an in-flight retry without publishing it or retaining its original-resolution image", async () => {
  const f = retryFixture();
  let finish;
  f.engine.recognize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    const reading = f.reader.read(f.input, () => {}, f.reference);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    f.reader.dispose();
    finish(f.pack([{ ...f.initial, text: "Total", confidence: 96 }]));
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(f.engine.terminate).toHaveBeenCalledTimes(1);
    expect(f.urls.revokeObjectURL).toHaveBeenCalledWith("blob:retained-photo");
    expect(f.decoded().src).toBe("");
    expect([...f.copies, f.prepared].every(c => c.width === 0 && c.height === 0)).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});

it("recovers a missed navigation QR beside a misread caption, and retains additions and moved captions", async () => {
  const { createEntryQrSymbol } = await import("../pdf/navigationQr.js");
  const { preparePhotoReadingPixels } = await import("./photoReadingPixels.js");
  const { default: QRCode } = await import("qrcode");
  const page = createCanvas(600, 600), ctx = page.getContext("2d");
  const token = (text, x0, x1, y0) => ({ text, confidence: 95, bbox: { x0, y0, x1, y1: y0 + 20 } });
  const pack = words => ({ data: { blocks: [{ paragraphs: [{ lines: [{ words }] }] }] } });
  const body = token("Friday", 20, 80, 20);
  const first = [token("Verity", 196, 257, 244), token("at", 265, 281, 246), token("qred.org", 288, 378, 248)];
  const enlarged = [token("Verify", 16, 138, 16), token("at", 154, 186, 16), token("qred.org", 200, 380, 16)];
  const extra = token("Paid", 380, 428, 244);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  try {
    for (const variant of ["ordinary", "extra", "moved", "duplicate", "wrong link", "changed lettering", "misread URL", "printed gred.org", "tilted word", "weak reread", "weak URL recovered", "weak URL at threshold", "weak URL below threshold"]) {
      const symbol = variant === "wrong link" ? QRCode.create("EXAMPLE.ORG") : createEntryQrSymbol();
      ctx.fillStyle = "#c8c8c8"; ctx.fillRect(0, 0, 600, 600);
      ctx.fillStyle = "#393939";
      for (let y = 0; y < symbol.modules.size; y++) for (let x = 0; x < symbol.modules.size; x++) {
        if (symbol.modules.get(y, x)) ctx.fillRect(245 + x * 4, 140 + y * 4, 4, 4);
      }
      const engine = worker(), moved = first.map(w => ({ ...w, bbox: { ...w.bbox, y0: 440, y1: 460 } }));
      const urlVariant = variant === "misread URL" || variant === "printed gred.org";
      const wholeCaption = urlVariant ? [{ ...first[0], text: "Verify" }, first[1], { ...first[2], text: "gred.org" }] : first;
      const original = variant === "moved" ? moved : [...wholeCaption, ...(variant === "extra" ? [extra] : variant === "duplicate" ? moved : [])];
      engine.recognize.mockResolvedValueOnce(pack([body, ...original]));
      // Interpolation can blur the URL's descender. Keep the straight
      // reading unless only the caption's first word remains unclear.
      if (variant === "tilted word") engine.recognize.mockResolvedValueOnce(pack([{ ...enlarged[0], text: "Verily" }, ...enlarged.slice(1)]));
      const weakUrlRetry = ["weak URL recovered", "weak URL at threshold", "weak URL below threshold"].includes(variant);
      if (weakUrlRetry) {
        // A tiny URL descender needs more sampling detail. This is one
        // bounded fresh draw of original pixels, with no URL or signed
        // document wording supplied to recognition.
        engine.recognize.mockResolvedValueOnce(pack([...enlarged.slice(0, 2), { ...enlarged[2], text: "gred.org", confidence: 64 }]));
        engine.recognize.mockImplementationOnce(async detail => {
          expect(detail.width).toBe((first.at(-1).bbox.x1 - first[0].bbox.x0 + 16) * 3);
          const urlConfidence = variant === "weak URL below threshold" ? 84 : variant === "weak URL at threshold" ? 85 : 95;
          return pack(enlarged.map(word => ({ ...word, confidence: word.text === "qred.org" ? urlConfidence : 95,
            bbox: Object.fromEntries(Object.entries(word.bbox).map(([key, value]) => [key, value * 1.5])) })));
        });
      }
      engine.recognize.mockResolvedValue(pack(
        variant === "printed gred.org" ? [...enlarged.slice(0, 2), { ...enlarged[2], text: "gred.org" }] :
          variant === "weak reread" ? enlarged.map(word => ({ ...word, confidence: 40 })) :
          variant === "changed lettering" ? [enlarged[0], enlarged[1], { ...enlarged[2], text: "other.org" }] : enlarged));
      const prepare = async canvas => {
        // Whole-page detection misses the small code. Decode any targeted crop from its actual pixels.
        if (canvas === page) return { canvas: createCanvas(1, 1), codes: [] };
        const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
        return { canvas: createCanvas(1, 1), codes: preparePhotoReadingPixels(pixels).codes };
      };
      const reader = createPhotoOcrReader(() => Promise.resolve(engine), prepare);
      try {
        const result = await reader.read(page, () => {}, { pageNumber: 1 });
        const items = createReviewItems(comparePageReading("Friday", result, page, undefined, { pageNumber: 1 }));
        for (const call of engine.recognize.mock.calls) expect(call.slice(1)).toEqual([{}, { text: true, blocks: true }]);
        if (weakUrlRetry) expect(engine.recognize).toHaveBeenCalledTimes(3);
        if (variant === "weak URL below threshold") expect(result.words.some(word => word.confirmedNavigationCaption)).toBe(false);
        if (variant === "weak URL at threshold") expect(result.words.filter(word => word.confirmedNavigationCaption)).toHaveLength(3);
        if (["printed gred.org", "weak reread"].includes(variant)) expect(engine.recognize).toHaveBeenCalledTimes(2);
        if (["ordinary", "misread URL", "tilted word", "weak URL recovered", "weak URL at threshold"].includes(variant)) expect(items, variant).toEqual([]);
        else if (variant === "printed gred.org") expect(items.map(i => i.difference.observed)).toContain("Verify at gred.org");
        else if (variant === "extra") expect(items.map(i => i.difference.observed), variant).toEqual(["Paid"]);
        else expect(items.some(i => /Verity/.test(i.difference.observed)), variant).toBe(true);
      } finally { reader.dispose(); }
    }
  } finally { vi.unstubAllGlobals(); }
});

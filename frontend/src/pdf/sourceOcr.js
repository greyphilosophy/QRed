import { createWorker } from "tesseract.js";
import { DOCUMENT_OCR_PARAMETERS, openLocalOcrWorker, recognizedWords } from "../ocrEngine.js";
import { AnnotationMode } from "pdfjs-dist/legacy/build/pdf.mjs";
import { pdfOcrViewport } from "./pdfOcrViewport.js";
import { buildSourceOcrBaseline } from "./sourceOcrBaseline.js";
import { MAX_PHOTO_LINE_HEIGHT } from "../verifier/photoTextLayout.js";

export { addSourceReadings } from "./sourceReadings.js";

// The worker lives only for this PDF. Both the model and the image stay local.
export function createSourceOcr(workerFactory = createWorker) {
  let worker, unavailable;
  async function prepare(signal) {
    signal?.throwIfAborted();
    if (unavailable) throw unavailable;
    if (worker) return worker;
    let nodeModel = null;
    if (import.meta.env.SSR) {
      const { createRequire } = await import("node:module");
      const { dirname } = await import("node:path");
      nodeModel = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
    }
    try {
      worker = await openLocalOcrWorker(workerFactory, () => {}, nodeModel);
      await worker.setParameters(DOCUMENT_OCR_PARAMETERS);
    } catch (cause) {
      unavailable = new Error("The English text reader could not load.", { cause });
      unavailable.name = "SourceOcrUnavailable";
      throw unavailable;
    }
    return worker;
  }
  async function readRaster(page, factory, viewport, round, signal, consume, optional = false) {
    const engine = await prepare(signal);
    signal?.throwIfAborted();
    const width = Math.max(1, round(viewport.width)), height = Math.max(1, round(viewport.height));
    let surface, task, abort, captured = false;
    try {
      surface = factory.create(width, height);
      task = page.render({ canvasContext: surface.context, viewport, annotationMode: AnnotationMode.ENABLE });
      const stopped = new Promise((_, reject) => {
        abort = () => { task.cancel(); reject(signal.reason); };
        signal?.addEventListener("abort", abort, { once: true });
      });
      await Promise.race([task.promise, stopped]);
      signal?.throwIfAborted();
      const input = import.meta.env.SSR ? surface.canvas.toBuffer("image/png") : surface.canvas;
      const { data } = await Promise.race([engine.recognize(input, {}, { blocks: true }), stopped]);
      signal?.throwIfAborted();
      captured = true;
      return await consume(recognizedWords(data, 1, height), surface.context, width, height);
    } catch (error) {
      signal?.throwIfAborted();
      // A failed optional second capture does not erase a successful primary
      // reading. Comparison/encoding errors after capture must still surface.
      if (!optional || captured) throw error;
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      // A cancelled PDF.js task must release the surface before we destroy it.
      if (signal?.aborted && task) await task.promise.catch(() => {});
      if (surface) factory.destroy(surface);
    }
  }
  return {
    read(page, factory, signal) {
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, Math.sqrt(5_000_000 / (base.width * base.height)));
      return readRaster(page, factory, page.getViewport({ scale }), Math.floor, signal, (words, _context, width, height) =>
        words.map(word => ({ ...word, bbox: { x0: word.bbox.x0 / width, x1: word.bbox.x1 / width,
          y0: word.bbox.y0 / height, y1: word.bbox.y1 / height } })));
    },
    async readBaseline(page, factory, readings, signal, onStart) {
      if (!readings.lines.length || !readings.text.trim() || readings.lines.some(line =>
        Math.round(line.height * 65535) / 65535 > MAX_PHOTO_LINE_HEIGHT)) return;
      await onStart?.();
      return readRaster(page, factory, pdfOcrViewport(page), Math.ceil, signal,
        (words, context) => buildSourceOcrBaseline(readings, words, context, signal), true);
    },
    async close() { if (worker) { const current = worker; worker = null; await current.terminate(); } },
  };
}

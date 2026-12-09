import { createWorker } from "tesseract.js";
import { DOCUMENT_OCR_PARAMETERS, openLocalOcrWorker, recognizedWords } from "../ocrEngine.js";
import { preparePhotoReading } from "./photoReading.js";
import { recoverPhotoCaptions } from "./photoCaptionRecovery.js";
import { runPhotoTextRetries } from "./photoTextRecovery.js";
import { TEXT_RETRY_MS, TEXT_RETRY_PIXELS } from "./photoOcrRetry.js";
import { needsPageReread, pageReadingCanvas, preferPageReread } from "./photoOcrFallback.js";
import { discoverUnobservedInk, prepareInkDiscovery } from "./inkDiscoveryClient.js";
import { observeSealedOcr } from "./ocrBaselineComparison.js";
import { confirmNavigationInk } from "./photoNavigationInk.js";

// Opt in only while real capture/device validation is pending. Discovery adds
// inspection regions, never words or an automatic alteration verdict.
const INK_DISCOVERY_ENABLED = import.meta.env?.VITE_ENABLE_INK_DISCOVERY === "true";

export function createPhotoOcrReader(workerFactory = createWorker, prepareImage = preparePhotoReading,
  { inspectInk = INK_DISCOVERY_ENABLED, discoverInk = discoverUnobservedInk } = {}) {
  let worker = null, pending = null, generation = 0;
  let preprocessing = null;
  let progress = () => {};
  let inkPreparationStarted = false;

  async function prepare(onProgress = () => {}) {
    progress = onProgress;
    if (inspectInk && !inkPreparationStarted) {
      inkPreparationStarted = true;
      // Best-effort caching of public code; the optional worker must never
      // prevent the primary reader from preparing or working offline.
      void Promise.resolve().then(prepareInkDiscovery).catch(() => {});
    }
    if (worker) return worker;
    if (!pending) {
      const epoch = generation;
      pending = openLocalOcrWorker(workerFactory, event => { if (epoch === generation) progress(event); }).then(async next => {
        if (epoch !== generation) { await next.terminate(); throw new Error("Reading cancelled."); }
        worker = next;
        // A pale watermark can dominate a page-wide threshold and turn the
        // background into letters. Local adaptive thresholding reads the
        // original pixels, including faint additions, without a second pass.
        // A less aggressive factor retains light-gray additions that the
        // engine's default Sauvola factor can discard beside a watermark.
        await next.setParameters(DOCUMENT_OCR_PARAMETERS);
        return next;
      }).catch(error => {
        if (epoch === generation) { pending = null; worker?.terminate(); worker = null; }
        throw error;
      });
    }
    return pending;
  }

  return {
    prepare,
    async read(canvas, onProgress = () => {}, reference = {}) {
      let pass = 0;
      const current = await prepare(event => {
        if (pass === 1) onProgress(event);
      });
      // The signed text is deliberately never supplied to the recognition engine.
      const recognize = async image => {
        controller.signal.throwIfAborted();
        pass++;
        const { data } = await current.recognize(image, {}, { text: true, blocks: true });
        controller.signal.throwIfAborted();
        onProgress({ status: "processing" });
        return recognizedWords(data, pass, image === canvas ? canvas.height : undefined);
      };
      const controller = new AbortController();
      preprocessing = controller;
      let prepared, source = null;
      try {
        // OCR and bounded image preparation use separate workers. Neither QR
        // searching nor contrast processing may block input and cancellation.
        const preparation = Promise.resolve().then(() => prepareImage(canvas, { signal: controller.signal })).then(result => {
          if (controller.signal.aborted) {
            if (result.canvas) result.canvas.width = result.canvas.height = 0;
            throw new DOMException("Reading cancelled", "AbortError");
          }
          prepared = result;
          // A PDF raster is already the complete visible page. Preserve that
          // known boundary even though its PNG has no desk/paper edge to find.
          // Signed layout validation still checks page shape and text anchors.
          if (reference.pdfPage === true) prepared.corners = [
            { x: 0, y: 0 }, { x: canvas.width, y: 0 },
            { x: canvas.width, y: canvas.height }, { x: 0, y: canvas.height },
          ];
        });
        let [words] = await Promise.all([recognize(canvas), preparation]);
        if (controller.signal.aborted) throw new DOMException("Reading cancelled", "AbortError");
        const sealedOcr = reference.evidence?.ocrBaseline
          ? await observeSealedOcr(canvas, words, reference, prepared.corners, controller.signal) : undefined;
        controller.signal.throwIfAborted();
        // The filtered copy is a last resort for empty segmentation. A noisy
        // original can also get one independent, stronger-threshold reading;
        // preserve its first reading and label the second pass's limitations.
        let contrastAssisted = words.length === 0, originalReading;
        if (contrastAssisted) words = await recognize(prepared.canvas);
        else if (needsPageReread(words)) {
          const page = pageReadingCanvas(prepared.canvas, prepared.corners);
          if (page) try {
            await current.setParameters({ thresholding_kfactor: "0.34" });
            const reread = await recognize(page);
            if (preferPageReread(words, reread)) {
              originalReading = words; words = reread; contrastAssisted = true;
            }
          } finally {
            page.width = page.height = 0;
            if (worker === current) await current.setParameters({ thresholding_kfactor: "0.2" });
          }
        }
        const captions = await recoverPhotoCaptions(canvas, words, prepared.codes, {
          pageNumber: reference.pageNumber, prepareImage, signal: controller.signal, recognize,
          setParameters: parameters => current.setParameters(parameters),
          restoreParameters: async () => {
            if (worker === current) await current.setParameters({ tessedit_pageseg_mode: "3" });
          },
        });
        words = captions.words;
        prepared.codes = captions.codes;
        prepared.codes = confirmNavigationInk(canvas, prepared.codes,
          { pageNumber: reference.pageNumber, signal: controller.signal });
        const retried = await runPhotoTextRetries(canvas,
          { words, codes: prepared.codes, corners: prepared.corners, sealedOcr, contrastAssisted, originalReading }, reference, {
            signal: controller.signal, recognize,
            setParameters: parameters => current.setParameters(parameters),
            restoreParameters: async parameters => {
              if (worker === current) await current.setParameters(parameters);
            },
            loadSource: async deadline => {
              if (!source) source = await openPhotoSource(reference.file, { signal: controller.signal, deadline });
              return source;
            },
          });
        words = retried.words;
        const { retryReviews, resolvedCrops, retryDeadline, retryPixels } = retried;
        controller.signal.throwIfAborted();
        let inkInspection;
        if (inspectInk) {
          const deadline = retryDeadline ?? performance.now() + TEXT_RETRY_MS;
          const maxPixels = Math.max(0, TEXT_RETRY_PIXELS - retryPixels);
          try {
            if (reference.file && !source && maxPixels > 0 && performance.now() < deadline) {
              source = await openPhotoSource(reference.file, { signal: controller.signal, deadline });
              controller.signal.throwIfAborted();
            }
            const sx = (source?.width || canvas.width) / canvas.width;
            const sy = (source?.height || canvas.height) / canvas.height;
            const input = source ? {
              width: source.width, height: source.height,
              readTile(x, y, width, height) {
                const tile = document.createElement("canvas");
                tile.width = width; tile.height = height;
                try {
                  const context = tile.getContext("2d", { willReadFrequently: true });
                  context.drawImage(source.image, x, y, width, height, 0, 0, width, height);
                  return context.getImageData(0, 0, width, height);
                } finally { tile.width = tile.height = 0; }
              },
            } : canvas;
            const observed = words.map(word => ({ confidence: word.confidence,
              ...(word.bbox ? { bbox: { x0: word.bbox.x0 * sx, y0: word.bbox.y0 * sy,
                x1: word.bbox.x1 * sx, y1: word.bbox.y1 * sy } } : {}) }));
            onProgress({ status: "processing" });
            const result = await discoverInk(input, observed, { signal: controller.signal,
              timeBudgetMs: Math.max(0, deadline - performance.now()), maxPixels });
            controller.signal.throwIfAborted();
            inkInspection = { ...result, regions: result.regions.map(region => ({ ...region,
              bbox: { x0: region.bbox.x0 / sx, y0: region.bbox.y0 / sy,
                x1: region.bbox.x1 / sx, y1: region.bbox.y1 / sy } })) };
          } catch (error) {
            controller.signal.throwIfAborted();
            if (error?.name === "AbortError") throw error;
            inkInspection = { regions: [], complete: false, reason: "unavailable" };
          }
        }
        return { words, codes: prepared.codes, corners: prepared.corners, contrastAssisted, retryReviews, originalReading,
          ...(sealedOcr ? { sealedOcr } : {}), ...(inkInspection ? { inkInspection } : {}),
          ...(originalReading && resolvedCrops.length ? { resolvedCrops } : {}) };
      } finally {
        controller.abort();
        source?.release();
        if (preprocessing === controller) preprocessing = null;
        if (prepared?.canvas) prepared.canvas.width = prepared.canvas.height = 0;
      }
    },
    dispose() {
      generation += 1;
      progress = () => {};
      preprocessing?.abort(); preprocessing = null;
      worker?.terminate();
      worker = null;
      pending = null;
    },
  };
}

async function openPhotoSource(file, { signal, deadline = Infinity } = {}) {
  signal?.throwIfAborted();
  if (performance.now() >= deadline) return null;
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP page photo.");
  }
  if (file.size > 30 * 1024 * 1024) throw new Error("Choose a photo smaller than 30 MB.");
  const url = URL.createObjectURL(file);
  let image, timer, abort, released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (image) image.src = "";
    URL.revokeObjectURL(url);
  };
  try {
    image = new Image();
    image.src = url;
    const stopped = new Promise((resolve, reject) => {
      abort = () => { reject(new DOMException("Reading cancelled", "AbortError")); release(); };
      signal?.addEventListener("abort", abort, { once: true });
      if (Number.isFinite(deadline)) timer = setTimeout(() => { resolve(false); release(); }, Math.max(0, deadline - performance.now()));
      if (signal?.aborted) abort();
    });
    const decoded = await Promise.race([image.decode().then(() => true), stopped]);
    signal?.throwIfAborted();
    if (!decoded || performance.now() >= deadline) { release(); return null; }
    const pixels = image.naturalWidth * image.naturalHeight;
    if (!pixels || pixels > 60_000_000) throw new Error("Choose a photo with at most 60 megapixels.");
    return { image, width: image.naturalWidth, height: image.naturalHeight,
      release };
  } catch (error) { release(); throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
}

export async function openPagePhoto(file) {
  const source = await openPhotoSource(file);
  try {
    const { image, width, height } = source;
    const scale = Math.min(1, Math.sqrt(6_000_000 / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("This browser cannot open the page photo.");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally { source.release(); }
}

export function photoPreviewUrl(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (!blob) reject(new Error("This browser cannot display the page photo."));
    else resolve(URL.createObjectURL(blob));
  }, "image/png"));
}

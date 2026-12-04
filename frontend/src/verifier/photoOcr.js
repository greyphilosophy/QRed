import { createWorker } from "tesseract.js";
import { DOCUMENT_OCR_PARAMETERS, openLocalOcrWorker, recognizedWords } from "../ocrEngine.js";
import { captionLineCandidates, comparePageReading, isPrintedCaption, preparePhotoReading } from "./photoReading.js";
import { locateNavigationCaption, navigationCaptionRetryScale } from "./photoNavigationCaption.js";
import { indicesInsidePhotoCrop, signedPhotoLines } from "./photoTextLayout.js";
import { applyTextRetries, planTextRetries, MAX_TEXT_RETRIES, TEXT_RETRY_MS, TEXT_RETRY_PIXELS } from "./photoOcrRetry.js";
import { needsPageReread, pageReadingCanvas, preferPageReread } from "./photoOcrFallback.js";
import { spacePhotoLine } from "./photoLineSpacing.js";
import { planDateTableRetry, contrastCropCanvas, prepareDateColumn, applyDateColumn } from "./photoDateTable.js";
import { selectProseReading } from "./photoProseRetry.js";
import { dateReadingCanvas } from "./photoDateField.js";
import { discoverUnobservedInk, prepareInkDiscovery } from "./inkDiscoveryClient.js";
import { invertSolidFill, mergeArtifactRetries, solidFillRetries, uniformPunctuationArtifacts } from "./photoOcrArtifacts.js";
import { observeSealedOcr } from "./ocrBaselineComparison.js";
import { confirmNavigationInk } from "./photoNavigationInk.js";
import { OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";
import { completeIdentifierReading, identifierReadingCanvas } from "./photoIdentifierRetry.js";

const MAX_EMPTY_CROP_RETRIES = 2;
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
        // Only the first whole-page reading has a useful percentage. Recovery
        // and caption passes are additional work, not a restart of page progress.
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
        const navigation = await locateNavigationCaption(canvas, words, prepared.codes,
          { pageNumber: reference.pageNumber, prepareImage, signal: controller.signal });
        const candidates = captionLineCandidates(words, prepared.codes).filter(line =>
          !navigation || !line.indices.some(i => navigation.line.indices.includes(i)));
        if (navigation) candidates.unshift(navigation.line);
        if (candidates.length) {
          const removed = new Set(), replacements = new Map();
          await current.setParameters({ tessedit_pageseg_mode: "7" });
          try {
            for (const line of candidates) {
              const left = Math.max(0, Math.floor(line.x0) - 8), top = Math.max(0, Math.floor(line.y0) - 8);
              const width = Math.min(canvas.width - left, Math.ceil(line.x1) - left + 8);
              const height = Math.min(canvas.height - top, Math.ceil(line.y1) - top + 8);
              if (width * height > 250000) continue;
              const detail = document.createElement("canvas");
              let scale = 2;
              detail.width = width * scale; detail.height = height * scale;
              try {
                const context = detail.getContext("2d");
                const draw = () => context.drawImage(canvas, left, top, width, height, 0, 0, detail.width, detail.height);
                draw();
                let caption = await recognize(detail), inverse;
                // Interpolation can blur the URL's descender. Keep the straight
                // reading unless only the caption's first word remains unclear.
                if (line.tilt && /^Veri[lt]y at qred\.org$/.test(caption.map(w => w.text).join(" "))) {
                  context.fillStyle = "white"; context.fillRect(0, 0, detail.width, detail.height);
                  context.translate(detail.width / 2, detail.height / 2); context.rotate(-line.tilt);
                  context.translate(-detail.width / 2, -detail.height / 2);
                  draw();
                  caption = await recognize(detail);
                  inverse = context.getTransform().inverse();
                }
                const retryScale = line === navigation?.line
                  ? navigationCaptionRetryScale(caption, navigation.code, { width, height }) : 0;
                if (retryScale) {
                  // A tiny URL descender needs more sampling detail. This is
                  // one bounded fresh draw of original pixels, with no URL or
                  // signed document wording supplied to recognition.
                  scale = retryScale;
                  detail.width = width * scale; detail.height = height * scale;
                  inverse = undefined;
                  draw();
                  caption = await recognize(detail);
                }
                if (!isPrintedCaption(caption)) continue;
                const mapped = caption.map(word => {
                  const { x0, x1, y0, y1 } = word.bbox;
                  const points = [{ x: x0, y: y0 }, { x: x0, y: y1 }, { x: x1, y: y0 }, { x: x1, y: y1 }]
                    .map(p => inverse ? inverse.transformPoint(p) : p);
                  return { ...word, bbox: {
                    x0: left + Math.min(...points.map(p => p.x)) / scale, x1: left + Math.max(...points.map(p => p.x)) / scale,
                    y0: top + Math.min(...points.map(p => p.y)) / scale, y1: top + Math.max(...points.map(p => p.y)) / scale,
                  } };
                });
                const x0 = Math.min(...mapped.map(w => w.bbox.x0)), x1 = Math.max(...mapped.map(w => w.bbox.x1));
                // Preserve every original word outside the newly read caption.
                // In particular, never drop a nearby addition the crop missed.
                const replaced = line.indices.filter(i => {
                  const center = (words[i].bbox.x0 + words[i].bbox.x1) / 2;
                  return center >= x0 && center <= x1;
                });
                if (line === navigation?.line) {
                  // All three printed words must occupy their original places on an
                  // independent reading. Other lettering inside or beside this crop
                  // never belongs to the confirmed caption.
                  if (caption.map(w => w.text).join(" ") !== "Verify at qred.org" ||
                      caption.some(word => !(word.confidence >= OCR_REVIEW_THRESHOLD)) ||
                      replaced.length !== 3 || mapped.some((w, j) => {
                        const b = words[line.indices[j]].bbox, center = (w.bbox.x0 + w.bbox.x1) / 2;
                        return center < b.x0 || center > b.x1 || w.bbox.y1 <= b.y0 || w.bbox.y0 >= b.y1;
                      })) continue;
                  if (line.retainUrlBounds) {
                    const before = words[line.indices[2]].bbox, after = mapped[2].bbox;
                    // The weak doubled-glyph route cannot drop a real prefix,
                    // suffix or outside stroke merely because a tighter word
                    // box reads as the expected URL. Retain every original edge.
                    if (![after.x0, after.y0, after.x1, after.y1].every(Number.isFinite) ||
                        after.x0 > before.x0 || after.y0 > before.y0 || after.x1 < before.x1 || after.y1 < before.y1) continue;
                  }
                  mapped.forEach((word, j) => {
                    word.confirmedNavigationCaption = true;
                    // Keep the tighter glyph bounds from the original photograph.
                    word.bbox = words[line.indices[j]].bbox;
                  });
                  if (!prepared.codes.includes(navigation.code)) prepared.codes = [...prepared.codes, navigation.code];
                }
                if (replaced.length) {
                  replaced.forEach(i => removed.add(i));
                  replacements.set(Math.min(...replaced), mapped);
                }
              } finally { detail.width = detail.height = 0; }
            }
          } finally { if (worker === current) await current.setParameters({ tessedit_pageseg_mode: "3" }); }
          words = words.flatMap((word, index) => replacements.get(index) || (removed.has(index) ? [] : [word]));
        }
        prepared.codes = confirmNavigationInk(canvas, prepared.codes,
          { pageNumber: reference.pageNumber, signal: controller.signal });
        let retryReviews = [], resolvedCrops = [], retryDeadline, retryPixels = 0;
        if (reference.text?.trim() && (!contrastAssisted || originalReading)) {
          const reading = { words, codes: prepared.codes, corners: prepared.corners, sealedOcr };
          const compareWords = nextWords => comparePageReading(reference.text, { ...reading, words: nextWords },
            canvas, reference.evidence, { pageNumber: reference.pageNumber });
          const comparison = compareWords(words);
          const lines = signedPhotoLines(reference.text, reference.evidence, prepared.corners, canvas, words);
          let candidates = planTextRetries(words, comparison, lines, canvas);
          const fills = solidFillRetries(canvas, words, Math.min(500000, TEXT_RETRY_PIXELS));
          if (fills.length) candidates = mergeArtifactRetries(candidates, fills, MAX_TEXT_RETRIES);
          const table = planDateTableRetry(words, lines, canvas);
          if (table || candidates.length) {
            const replacements = [], deadline = retryDeadline = performance.now() + TEXT_RETRY_MS;
            const artifactBudget = { remainingPixels: 250000, remainingAttempts: 2 };
            let pixels = 0, retries = 0, emptyRetries = 0;
            const recognizeRetry = image => { retries++; return recognize(image); };
            // A local threshold can recover a numeric column beside a watermark.
            // Keep unresolved disagreements, including faint words it misses.
            await current.setParameters({ tessedit_pageseg_mode: "7", thresholding_kfactor: "0.34" });
            try {
              if (table) {
                if (reference.file) source = await openPhotoSource(reference.file, { signal: controller.signal, deadline });
                controller.signal.throwIfAborted();
                const crop = performance.now() < deadline && prepareDateColumn(source?.image || canvas, table,
                  (source?.width || canvas.width) / canvas.width, (source?.height || canvas.height) / canvas.height,
                  Math.min(500000, TEXT_RETRY_PIXELS));
                if (crop) try {
                  pixels += crop.canvas.width * crop.canvas.height;
                  await current.setParameters({ tessedit_pageseg_mode: "6" });
                  const read = await recognizeRetry(crop.canvas);
                  const result = applyDateColumn(words, table, read.filter(w => w.bbox).map(w => ({ ...w, bbox: crop.project(w.bbox) })));
                  words = result.words; retryReviews.push(...result.retryReviews);
                  const replanned = planTextRetries(words, compareWords(words), lines, canvas);
                  const remainingFills = fills.flatMap(fill => {
                    const indices = indicesInsidePhotoCrop(words, fill.bbox);
                    return indices?.length ? [{ ...fill, indices }] : [];
                  });
                  candidates = mergeArtifactRetries(replanned, remainingFills, MAX_TEXT_RETRIES - 1);
                } finally {
                  crop.canvas.width = crop.canvas.height = 0;
                  if (worker === current) await current.setParameters({ tessedit_pageseg_mode: "7" });
                }
              }
              for (const candidate of candidates) {
                if (performance.now() >= deadline || retries >= MAX_TEXT_RETRIES) break;
                controller.signal.throwIfAborted();
                const box = candidate.bbox, width = box.x1 - box.x0, height = box.y1 - box.y0;
                if (candidate.identifierKind) {
                  const crop = identifierReadingCanvas(canvas, box, Math.min(500000, TEXT_RETRY_PIXELS - pixels));
                  if (!crop) continue;
                  try {
                    await current.setParameters({ thresholding_kfactor: "0.2" });
                    if (performance.now() >= deadline) break;
                    pixels += crop.canvas.width * crop.canvas.height;
                    const read = await recognizeRetry(crop.canvas);
                    const mapped = completeIdentifierReading(candidate, words[candidate.indices[0]], read, crop.project);
                    if (mapped.length) replacements.push({ candidate, words: mapped });
                  } finally {
                    crop.canvas.width = crop.canvas.height = 0;
                    if (worker === current) await current.setParameters({ thresholding_kfactor: "0.34" });
                  }
                  continue;
                }
                if (candidate.dateField) {
                  const detail = dateReadingCanvas(canvas, box, Math.min(500000, TEXT_RETRY_PIXELS - pixels));
                  if (!detail) continue;
                  pixels += detail.width * detail.height;
                  try {
                    const read = await recognizeRetry(detail);
                    // Only a single complete date may replace the isolated
                    // word. Its position is the original word's page location.
                    if (read.length === 1 && read[0].bbox) {
                      const original = words[candidate.indices[0]];
                      replacements.push({ candidate, words: [{ ...read[0], bbox: original.bbox, lineId: original.lineId }] });
                    }
                  } finally { detail.width = detail.height = 0; }
                  continue;
                }
                // Only line crops need the retained file at native resolution.
                if (reference.file && !source) {
                  source = await openPhotoSource(reference.file, { signal: controller.signal, deadline });
                  controller.signal.throwIfAborted();
                  if (performance.now() >= deadline) break;
                }
                const input = source?.image || canvas;
                const sx = (source?.width || canvas.width) / canvas.width;
                const sy = (source?.height || canvas.height) / canvas.height;
                if (candidate.prose || candidate.numericField) {
                  const crop = contrastCropCanvas(input, box, sx, sy, Math.min(500000, TEXT_RETRY_PIXELS - pixels), 1);
                  if (crop) try {
                    pixels += crop.canvas.width * crop.canvas.height;
                    if (candidate.prose) await current.setParameters({ tessedit_pageseg_mode: "6" });
                    const read = await recognizeRetry(crop.canvas);
                    const mapped = read.filter(w => w.bbox).map(w => ({ ...w, bbox: crop.project(w.bbox) }));
                    const evidence = candidate.prose ? selectProseReading(words, candidate, mapped) : mapped;
                    if (evidence?.length && (candidate.prose || evidence.length === 1)) replacements.push({ candidate, words: evidence });
                  } finally {
                    crop.canvas.width = crop.canvas.height = 0;
                    if (worker === current) await current.setParameters({ tessedit_pageseg_mode: "7" });
                  }
                  continue;
                }
                const scale = Math.min(Math.max(1, sx, 64 / height), 3, Math.sqrt(500000 / (width * height)));
                const detail = document.createElement("canvas");
                detail.width = Math.max(1, Math.round(width * scale));
                detail.height = Math.max(1, Math.round(height * scale));
                pixels += detail.width * detail.height;
                if (pixels > TEXT_RETRY_PIXELS) { detail.width = detail.height = 0; break; }
                try {
                  const context = detail.getContext("2d", { willReadFrequently: true });
                  context.drawImage(input, box.x0 * sx, box.y0 * sy, width * sx, height * sy,
                    0, 0, detail.width, detail.height);
                  if (candidate.solidFill) {
                    const pixels = context.getImageData(0, 0, detail.width, detail.height);
                    context.putImageData(invertSolidFill(pixels, box, candidate.solidFill), 0, 0);
                  }
                  const originalWidth = detail.width, originalHeight = detail.height;
                  const spaced = candidate.separatedValue || (originalReading && candidate.signedLine)
                    ? spacePhotoLine(context.getImageData(0, 0, originalWidth, originalHeight), candidate.separatedValue) : null;
                  if (candidate.separatedValue && !spaced) continue;
                  if (spaced) {
                    pixels += Math.max(0, spaced.width * spaced.height - originalWidth * originalHeight);
                    if (pixels > TEXT_RETRY_PIXELS) break;
                    detail.width = spaced.width; detail.height = spaced.height;
                    context.putImageData(new ImageData(spaced.data, spaced.width, spaced.height), 0, 0);
                  }
                  let read = await recognizeRetry(detail);
                  // Stronger thresholding can leave an inverse-text line empty.
                  // Reread the identical original-pixel crop with the page's
                  // gentler setting, never with expected wording or glyph hints.
                  // This is only empty-segmentation recovery; nonempty readings
                  // still use the existing confidence and conflict checks.
                  const cropPixels = detail.width * detail.height;
                  if (!read.length && !spaced && emptyRetries < MAX_EMPTY_CROP_RETRIES &&
                      retries < MAX_TEXT_RETRIES && pixels + cropPixels <= TEXT_RETRY_PIXELS &&
                      performance.now() < deadline) {
                    controller.signal.throwIfAborted();
                    await current.setParameters({ thresholding_kfactor: "0.2" });
                    try {
                      if (performance.now() < deadline) {
                        pixels += cropPixels; emptyRetries++;
                        read = await recognizeRetry(detail);
                      }
                    } finally {
                      if (worker === current) await current.setParameters({ thresholding_kfactor: "0.34" });
                    }
                  }
                  const sourceX = x => spaced ? spaced.sourceX[Math.max(0, Math.min(spaced.width, Math.round(x)))] : x;
                  const sourceY = y => spaced ? Math.max(0, Math.min(originalHeight, y - spaced.pad)) : y;
                  const mapped = read.filter(word => word.bbox).map(word => ({ ...word, bbox: {
                    x0: box.x0 + sourceX(word.bbox.x0) * width / originalWidth, x1: box.x0 + sourceX(word.bbox.x1) * width / originalWidth,
                    y0: box.y0 + sourceY(word.bbox.y0) * height / originalHeight, y1: box.y0 + sourceY(word.bbox.y1) * height / originalHeight,
                  } }));
                  if (mapped.length && spaced?.separator) {
                    const mark = spaced.separator;
                    mapped[0].precedingSeparatorBox = {
                      x0: box.x0 + mark.x0 * width / originalWidth, x1: box.x0 + mark.x1 * width / originalWidth,
                      y0: box.y0 + mark.y0 * height / originalHeight, y1: box.y0 + mark.y1 * height / originalHeight };
                  }
                  const nonText = uniformPunctuationArtifacts(canvas, candidate.indices.map(i => words[i]), mapped, artifactBudget);
                  replacements.push({ candidate, words: mapped, nonText });
                } finally { detail.width = detail.height = 0; }
              }
            } finally {
              retryPixels = pixels;
              if (worker === current) await current.setParameters({ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" });
            }
            const result = applyTextRetries(words, replacements, compareWords);
            words = result.words; resolvedCrops = result.resolvedCrops; retryReviews.push(...result.retryReviews);
          }
        }
        // Parameter restoration also yields. Cancellation can arrive after the
        // last recognition, including when the retry deadline has just expired.
        controller.signal.throwIfAborted();
        let inkInspection;
        if (inspectInk) {
          const deadline = retryDeadline ?? performance.now() + TEXT_RETRY_MS;
          const maxPixels = Math.max(0, TEXT_RETRY_PIXELS - retryPixels);
          try {
            // Read retained native pixels in bounded tiles when a source file
            // is available. Never inspect the contrast-assisted canvas, resize
            // a tile, or pass signed wording/layout into region discovery.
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
            // Optional discovery cannot erase a completed OCR result or imply
            // that unexamined regions were clear when its worker is unavailable.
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
    // Image.decode can stall independently of the processing worker. A late
    // decoded image cannot extend a retry budget or delay cancellation.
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

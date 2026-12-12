import { drawPhotoRegion } from "./photoOrientation.js";
import { comparePageReading } from "./photoReading.js";
import { indicesInsidePhotoCrop, signedPhotoLines } from "./photoTextLayout.js";
import { applyTextRetries, planTextRetries, MAX_TEXT_RETRIES, TEXT_RETRY_MS, TEXT_RETRY_PIXELS } from "./photoOcrRetry.js";
import { spacePhotoLine } from "./photoLineSpacing.js";
import { planDateTableRetry, contrastCropCanvas, prepareDateColumn, applyDateColumn } from "./photoDateTable.js";
import { selectProseReading } from "./photoProseRetry.js";
import { dateReadingCanvas } from "./photoDateField.js";
import { invertSolidFill, mergeArtifactRetries, solidFillRetries, uniformPunctuationArtifacts } from "./photoOcrArtifacts.js";
import { completeIdentifierReading, identifierReadingCanvas } from "./photoIdentifierRetry.js";

const MAX_EMPTY_CROP_RETRIES = 2;

export async function runPhotoTextRetries(canvas,
  { words, codes, corners, sealedOcr, contrastAssisted, originalReading }, reference,
  { signal, recognize, setParameters, restoreParameters, loadSource }) {
  let source = null;
  let retryReviews = [], resolvedCrops = [], retryDeadline, retryPixels = 0;
  if (reference.text?.trim() && (!contrastAssisted || originalReading)) {
    const reading = { words, codes, corners, sealedOcr };
    const compareWords = nextWords => comparePageReading(reference.text, { ...reading, words: nextWords },
      canvas, reference.evidence, { pageNumber: reference.pageNumber });
    const comparison = compareWords(words);
    const lines = signedPhotoLines(reference.text, reference.evidence, corners, canvas, words);
    let candidates = planTextRetries(words, comparison, lines, canvas);
    const fills = solidFillRetries(canvas, words, Math.min(500000, TEXT_RETRY_PIXELS));
    if (fills.length) candidates = mergeArtifactRetries(candidates, fills, MAX_TEXT_RETRIES);
    const table = planDateTableRetry(words, lines, canvas);
    if (table || candidates.length) {
      const replacements = [], deadline = retryDeadline = performance.now() + TEXT_RETRY_MS;
      const artifactBudget = { remainingPixels: 250000, remainingAttempts: 2 };
      let pixels = 0, retries = 0, emptyRetries = 0;
      const recognizeRetry = image => { retries++; return recognize(image); };
      await setParameters({ tessedit_pageseg_mode: "7", thresholding_kfactor: "0.34" });
      try {
        if (table) {
          if (reference.file) source = await loadSource(deadline);
          signal.throwIfAborted();
          const crop = performance.now() < deadline && prepareDateColumn(source?.image || canvas, table,
            (source?.width || canvas.width) / canvas.width, (source?.height || canvas.height) / canvas.height,
            Math.min(500000, TEXT_RETRY_PIXELS));
          if (crop) try {
            pixels += crop.canvas.width * crop.canvas.height;
            await setParameters({ tessedit_pageseg_mode: "6" });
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
            await restoreParameters({ tessedit_pageseg_mode: "7" });
          }
        }
        for (const candidate of candidates) {
          if (performance.now() >= deadline || retries >= MAX_TEXT_RETRIES) break;
          signal.throwIfAborted();
          const box = candidate.bbox, width = box.x1 - box.x0, height = box.y1 - box.y0;
          if (candidate.identifierKind) {
            const crop = identifierReadingCanvas(canvas, box, Math.min(500000, TEXT_RETRY_PIXELS - pixels));
            if (!crop) continue;
            try {
              await setParameters({ thresholding_kfactor: "0.2" });
              if (performance.now() >= deadline) break;
              pixels += crop.canvas.width * crop.canvas.height;
              const read = await recognizeRetry(crop.canvas);
              const mapped = completeIdentifierReading(candidate, words[candidate.indices[0]], read, crop.project);
              if (mapped.length) replacements.push({ candidate, words: mapped });
            } finally {
              crop.canvas.width = crop.canvas.height = 0;
              await restoreParameters({ thresholding_kfactor: "0.34" });
            }
            continue;
          }
          if (candidate.dateField) {
            const detail = dateReadingCanvas(canvas, box, Math.min(500000, TEXT_RETRY_PIXELS - pixels));
            if (!detail) continue;
            pixels += detail.width * detail.height;
            try {
              const read = await recognizeRetry(detail);
              if (read.length === 1 && read[0].bbox) {
                const original = words[candidate.indices[0]];
                replacements.push({ candidate, words: [{ ...read[0], bbox: original.bbox, lineId: original.lineId }] });
              }
            } finally { detail.width = detail.height = 0; }
            continue;
          }
          // Only line crops need the retained file at native resolution.
          if (reference.file && !source) {
            source = await loadSource(deadline);
            signal.throwIfAborted();
            if (performance.now() >= deadline) break;
          }
          const input = source?.image || canvas;
          const sx = (source?.width || canvas.width) / canvas.width;
          const sy = (source?.height || canvas.height) / canvas.height;
          if (candidate.prose || candidate.numericField) {
            const crop = contrastCropCanvas(input, box, sx, sy, Math.min(500000, TEXT_RETRY_PIXELS - pixels), 1);
            if (crop) try {
              pixels += crop.canvas.width * crop.canvas.height;
              if (candidate.prose) await setParameters({ tessedit_pageseg_mode: "6" });
              const read = await recognizeRetry(crop.canvas);
              const mapped = read.filter(w => w.bbox).map(w => ({ ...w, bbox: crop.project(w.bbox) }));
              const evidence = candidate.prose ? selectProseReading(words, candidate, mapped) : mapped;
              if (evidence?.length && (candidate.prose || evidence.length === 1)) replacements.push({ candidate, words: evidence });
            } finally {
              crop.canvas.width = crop.canvas.height = 0;
              await restoreParameters({ tessedit_pageseg_mode: "7" });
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
            drawPhotoRegion(context, input, box.x0 * sx, box.y0 * sy, width * sx, height * sy,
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
            const cropPixels = detail.width * detail.height;
            if (!read.length && !spaced && emptyRetries < MAX_EMPTY_CROP_RETRIES &&
                retries < MAX_TEXT_RETRIES && pixels + cropPixels <= TEXT_RETRY_PIXELS &&
                performance.now() < deadline) {
              signal.throwIfAborted();
              await setParameters({ thresholding_kfactor: "0.2" });
              try {
                if (performance.now() < deadline) {
                  pixels += cropPixels; emptyRetries++;
                  read = await recognizeRetry(detail);
                }
              } finally {
                await restoreParameters({ thresholding_kfactor: "0.34" });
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
        await restoreParameters({ tessedit_pageseg_mode: "3", thresholding_kfactor: "0.2" });
      }
      const result = applyTextRetries(words, replacements, compareWords);
      words = result.words; resolvedCrops = result.resolvedCrops; retryReviews.push(...result.retryReviews);
    }
  }
  return { words, retryReviews, resolvedCrops, retryDeadline, retryPixels };
}

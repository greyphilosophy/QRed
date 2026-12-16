import { pdf417Credentials } from "../qr/pdf417.js";
import { loadPdfTools } from "../pdf/loadPdfTools.js";
import { maskQrCode } from "../qr/maskQrCode.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { decodeSeal, qredPayloadFromPhotoScanResult, verifyQRedSeals } from "../qredVerifier.js";
import { scanPageAlignedImage } from "../qr/pageAlignedScan.js";
import { footerQrRegions, scanFooterSeals } from "../qr/footerSealScan.js";
import { isCredentialQrText, qredPayloadFromScanResult } from "../qr/qrPayload.js";
import { SEALS_PER_SHEET } from "../pdf/sealSheetLayout.js";
import { createPdfOriginalRasterCache } from "./pdfOriginalRasterCache.js";

const MAX_CODES_PER_PAGE = 64;
// An original 48 MP photo may remain in memory for trustworthy module
// sampling. Only the legacy QR-region fallback should use a reduced raster,
// otherwise that older path repeatedly allocates full-size image copies.
const MAX_LEGACY_SCAN_PIXELS = 8_000_000;
const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));

// Optional fixed-name timings for diagnostics; never emit text, page numbers,
// QR payloads, keys or pixels. No reporting occurs unless a caller opts in.
function measureStage(onTiming, stage, task) {
  if (!onTiming) return task();
  const start = performance.now();
  try { return task(); }
  finally { onTiming({ stage, milliseconds: Math.max(0, Math.round(performance.now() - start)) }); }
}

async function measureAsyncStage(onTiming, stage, task) {
  if (!onTiming) return task();
  const start = performance.now();
  try { return await task(); }
  finally { onTiming({ stage, milliseconds: Math.max(0, Math.round(performance.now() - start)) }); }
}


function scanRegions(width, height) {
  // Tight quadrants isolate adjacent dense codes. A centered row also keeps
  // the middle pair on a six-seal sheet whole across the horizontal split.
  // Overlapping halves preserve other quiet zones. Try the complete page first.
  const w = Math.ceil(width * 0.6), h = Math.ceil(height * 0.6);
  const middleX = Math.floor(width / 2), middleY = Math.floor(height / 2);
  return [
    { x: 0, y: 0, width, height },
    ...[[0, middleX], [middleX, width]].map(([left, right]) =>
      ({ x: left, y: Math.floor(height / 4), width: right - left, height: Math.ceil(height / 2) })),
    ...[[0, middleX], [middleX, width]].flatMap(([left, right]) =>
      [[0, middleY], [middleY, height]].map(([top, bottom]) =>
        ({ x: left, y: top, width: right - left, height: bottom - top }))),
    ...[0, width - w].map(x => ({ x, y: 0, width: w, height })),
    ...[0, height - h].map(y => ({ x: 0, y, width, height: h })),
  ];
}

const LEGACY_DOWNSAMPLE_OFFSETS = [[0, 0], [-1, 0], [0, -1], [-1, -1]];

function boundedLegacyRaster(image) {
  const { width, height, data } = image;
  if (width * height <= MAX_LEGACY_SCAN_PIXELS) return image;
  const scale = Math.sqrt(MAX_LEGACY_SCAN_PIXELS / (width * height));
  const w = Math.max(1, Math.floor(width * scale));
  const h = Math.max(1, Math.floor(height * scale));
  const pixels = new Uint8ClampedArray(w * h * 4);
  // Average adjacent observations so downsizing conventional QR photos
  // doesn't throw away narrow module edges via nearest-neighbor aliasing.
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.round((y + 0.5) * height / h - 0.5));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.round((x + 0.5) * width / w - 0.5));
      const start = (y * w + x) * 4;
      for (const [dx, dy] of LEGACY_DOWNSAMPLE_OFFSETS) {
        const px = Math.max(0, sx + dx), py = Math.max(0, sy + dy);
        const src = (py * width + px) * 4;
        for (let c = 0; c < 3; c++) pixels[start + c] += data[src + c] * 0.25;
      }
      pixels[start + 3] = 255;
    }
  }
  return { data: pixels, width: w, height: h };
}

// Equivalent to checking every cropped RGBA pixel for white RGB, but avoids
// allocating entire blank region buffers. Alpha is intentionally ignored.
export function regionIsPureWhiteRgb(pixels, width, region) {
  for (let y = region.y; y < region.y + region.height; y++) {
    const start = (y * width + region.x) * 4;
    const end = start + region.width * 4;
    for (let offset = start; offset < end; offset += 4) {
      if (pixels[offset] !== 255 || pixels[offset + 1] !== 255 || pixels[offset + 2] !== 255) return false;
    }
  }
  return true;
}

function regionPixels(pixels, width, region) {
  const data = new Uint8ClampedArray(region.width * region.height * 4);
  for (let row = 0; row < region.height; row++) {
    const start = ((region.y + row) * width + region.x) * 4;
    data.set(pixels.subarray(start, start + region.width * 4), row * region.width * 4);
  }
  return data;
}

export async function scanPdfPage(image, { onSeal = () => {}, onCredential, signal, pageAligned = true, onTiming } = {}) {
  const seals = new Set();
  let footerRegions = [];
  const fullSealSheet = () => {
    const pieces = [...seals].map(decodeSeal);
    return pieces.length > 0 && pieces.every(piece => piece.seal_sheet) &&
      (pieces.length === SEALS_PER_SHEET || pieces.every(piece => piece.document_bundle &&
        piece.document_id === pieces[0].document_id && piece.total_chunks === pieces.length));
  };
  // A whole-sheet locator can cross two dense adjacent symbols. Isolate dark
  // QR regions before masking any of the original pixels in the legacy pass.
  if (image.bounds || !pageAligned) {
    footerRegions = measureStage(onTiming, "pdf-footer-region-detection", () => footerQrRegions(image, { shouldContinue: () => !signal?.aborted, maxAreaFraction: .8 }));
    const candidates = measureStage(onTiming, "pdf-footer-symbol-decoding", () => scanFooterSeals(image, { shouldContinue: () => !signal?.aborted,
      regions: footerRegions, onCredential }));
    for (const code of candidates) {
      const seal = qredPayloadFromScanResult(code);
      if (!decodeSeal(seal)?.seal_sheet || seals.has(seal)) continue;
      seals.add(seal);
      await onSeal(seal, image);
      signal?.throwIfAborted();
    }
    // Four recovered codes may be only part of a six-seal sheet. Keep the
    // generated-sheet limit shared with pagination before skipping fallback.
    if (fullSealSheet()) return { seals: [...seals], limited: false };
  }
  // The page-aligned path is independent of QR finder detection and can
  // recover rectangular modules with virtual quiet zones. It sees only the
  // provided pixels; the original PDF's layout is never required.
  if (pageAligned) {
    signal?.throwIfAborted();
    const aligned = measureStage(onTiming, "pdf-page-aligned-recovery", () => scanPageAlignedImage(image, { deep: !image.bounds }));
    for (const { seal } of aligned) {
      if (!decodeSeal(seal) || seals.has(seal)) continue;
      seals.add(seal);
      await onSeal(seal, image);
      signal?.throwIfAborted();
    }
    // A complete one- or four-symbol page has nothing more to discover.
    // Incomplete page scans still try the historical region-based locator.
    if (!aligned.some(item => decodeSeal(item.seal)?.seal_sheet) &&
        (aligned.length === 4 || aligned.length === 1 && decodeSeal(aligned[0].seal)?.total_chunks === 1)) {
      return { seals: [...seals], limited: false };
    }
  }
  // Never clone and subdivide the full 12–48 MP original merely because the
  // page-aligned scan was incomplete. The legacy fallback operates on its own
  // bounded copy; collected seals still retain the ORIGINAL page photograph.
  const legacyStarted = onTiming ? performance.now() : null;
  try {
  if (onCredential && !seals.size) {
    for (const text of pdf417Credentials(image, () => !signal?.aborted)) onCredential(text);
  }
  const legacy = boundedLegacyRaster(image);
  // Most legacy misses never locate a code, so avoid cloning the entire page
  // until the first recovered QR must be masked in a mutable working buffer.
  // Take ownership before exposing the original frame to a callback, which
  // may mutate its pixels or transfer its backing buffer to a worker.
  let pixels = legacy.data;
  let ownsPixels = legacy !== image;
  // Keep optical candidates for deeper recovery after a partial preflight.
  // Generic half-page crops can bisect a shared quiet zone between dense codes.
  const sheetRegions = [...seals].some(seal => decodeSeal(seal)?.seal_sheet) ? footerRegions : [];
  const regions = [...sheetRegions.map(box => {
    const sx = legacy.width / image.width, sy = legacy.height / image.height;
    const x = Math.floor(box.x * sx), y = Math.floor(box.y * sy);
    return { x, y, width: Math.min(legacy.width, Math.ceil((box.x + box.width) * sx)) - x,
      height: Math.min(legacy.height, Math.ceil((box.y + box.height) * sy)) - y };
  }), ...scanRegions(legacy.width, legacy.height)];
  let codes = 0;
  for (let regionIndex = 0; regionIndex < regions.length; regionIndex++) {
    const region = regions[regionIndex];
    while (codes < MAX_CODES_PER_PAGE) {
      await yieldToBrowser();
      signal?.throwIfAborted();
      if (regionIsPureWhiteRgb(pixels, legacy.width, region)) break;
      const data = regionPixels(pixels, legacy.width, region);
      const code = scanQrImage(data, region.width, region.height);
      if (!code) break;
      codes++;
      // Preserve the pixels needed to recover subsequent codes before an
      // awaited onSeal callback can modify or detach the original raster.
      if (!ownsPixels) {
        pixels = new Uint8ClampedArray(pixels);
        ownsPixels = true;
      }
      const payload = qredPayloadFromPhotoScanResult(data, region.width, region.height, code);
      if (isCredentialQrText(payload)) onCredential?.(payload);
      if (decodeSeal(payload) && !seals.has(payload)) {
        seals.add(payload);
        await onSeal(payload, image);
        signal?.throwIfAborted();
        if (fullSealSheet()) return { seals: [...seals], limited: false };
      }
      // Navigation and unrelated QR codes are skipped too, so they cannot hide
      // another seal elsewhere on the page. Bound work on hostile input.
      if (!maskQrCode(pixels, legacy.width, legacy.height, code, region)) return { seals: [...seals], limited: true };
      // Removing an isolated code can make the remaining full-page geometry
      // readable. Revisit it before trying more small views.
      if (regionIndex > 0) { regionIndex = -1; break; }
    }
    if (codes === MAX_CODES_PER_PAGE) return { seals: [...seals], limited: true };
  }
  return { seals: [...seals], limited: false };
  } finally {
    if (legacyStarted !== null) onTiming({ stage: "pdf-legacy-qr-recovery", milliseconds: Math.max(0, Math.round(performance.now() - legacyStarted)) });
  }
}

export async function scanPdfSeals(file, { onSeal = () => {}, onCredential, onOriginalPage, onProgress = () => {}, signal, onTiming, maxBundlePages } = {}) {
  signal?.throwIfAborted();
  const { withPdfDocument, renderPdfPage, hasInvisibleText } = await loadPdfTools();
  signal?.throwIfAborted();
  try {
    return await withPdfDocument(file, async pdf => {
      const seen = new Set();
      const sheetRecords = new Map();
      // Only retain at most two otherwise-unsealed pages, within a 16 MiB
      // budget, and only when the caller needs appended-sheet originals.
      const originalRasters = onOriginalPage ? createPdfOriginalRasterCache() : null;
      let firstSheet = Infinity;
      const summary = { pageCount: pdf.numPages, pagesWithSeals: 0, sealCount: 0, missingPages: [], failedPages: [] };
      async function pageImage(number, checkText = false) {
        const cacheStarted = onTiming ? performance.now() : null;
        const cached = originalRasters?.get(number);
        if (cached) {
          if (cacheStarted !== null) onTiming({ stage: "pdf-original-raster-cache-hit", milliseconds: Math.max(0, Math.round(performance.now() - cacheStarted)) });
          return cached;
        }
        return measureAsyncStage(onTiming, "pdf-page-render", async () => {
          const page = await pdf.getPage(number);
          if (checkText) {
            try {
              if (await hasInvisibleText(page)) (summary.hiddenTextPages ??= []).push(number);
            } catch {
              (summary.uncheckedTextPages ??= []).push(number);
            }
            signal?.throwIfAborted();
          }
          const viewport = page.getViewport({ scale: 1 });
          const scale = Math.min(2, 8192 / Math.max(viewport.width, viewport.height),
            Math.sqrt(11_900_000 / (viewport.width * viewport.height)));
          return renderPdfPage(pdf, number, scale, { reference: true });
        });
      }
      for (let number = 1; number <= pdf.numPages; number++) {
        signal?.throwIfAborted();
        onProgress({ pageNumber: number, pageCount: pdf.numPages });
        await yieldToBrowser();
        try {
          const image = await pageImage(number, true);
          signal?.throwIfAborted();
          const collectCredential = onCredential ? text => onCredential(text, image, number) : undefined;
          const collectSeal = async (seal, frame) => {
            if (seen.has(seal)) return;
            seen.add(seal);
            const decoded = decodeSeal(seal);
            if (decoded.seal_sheet) {
              firstSheet = Math.min(firstSheet, number);
              const firstForRecord = !sheetRecords.has(decoded.document_id);
              sheetRecords.set(decoded.document_id, seal);
              await onSeal(seal, null, { replaceImage: firstForRecord, pdfPageNumber: number });
            } else {
              await onSeal(seal, frame, { pdfPageNumber: number });
            }
          };
          const result = await measureAsyncStage(onTiming, "pdf-optical-page-scan", () =>
            scanPdfPage(image, { signal, onTiming, onCredential: collectCredential, onSeal: collectSeal }));
          // A no-seal page has not been handed to any seal callback: its
          // original pixels are safe to retain until the appended sheet is read.
          if (originalRasters && !result.seals.length && !result.limited) originalRasters.remember(number, image);
          if (result.seals.length) summary.pagesWithSeals++;
          else summary.missingPages.push(number);
          if (result.limited) summary.failedPages.push({ pageNumber: number, message: "QR scan limit reached" });
        } catch (error) {
          signal?.throwIfAborted();
          summary.failedPages.push({ pageNumber: number, message: error.message });
        }
      }
      if (sheetRecords.size) {
        const groups = new Map();
        for (const seal of seen) {
          const id = decodeSeal(seal).document_id;
          if (!sheetRecords.has(id)) continue;
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push(seal);
        }
        const originalPages = new Set();
        for (const [id, seals] of groups) {
          signal?.throwIfAborted();
          // Page numbers route the raster; the UI verifies with the recipient's
          // trusted key before allowing any text or visual comparison.
          const recovered = await verifyQRedSeals(seals, undefined, undefined, { maxBundlePages });
          for (const page of recovered.document_bundle ? recovered.pages ?? [] : [recovered]) {
            if (!["VALID", "UNVERIFIED"].includes(page.status) || !page.pdf || page.page_count >= firstSheet) continue;
            try {
              if (onOriginalPage) {
                const image = await pageImage(page.page_number);
                signal?.throwIfAborted();
                await onOriginalPage(sheetRecords.get(id), image, { documentId: page.document_id, pdfPageNumber: page.page_number });
              }
              originalPages.add(page.page_number);
            } catch (error) {
              signal?.throwIfAborted();
              summary.failedPages.push({ pageNumber: page.page_number, message: error.message });
            }
          }
        }
        summary.originalPages = [...originalPages].sort((a, b) => a - b);
        summary.missingPages = summary.missingPages.filter(number => !originalPages.has(number));
      }
      summary.sealCount = seen.size;
      return summary;
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.name === "PasswordException") throw new Error("This PDF requires a password. Open an unlocked copy to read its seals.", { cause: error });
    throw error;
  }
}

export function pdfScanSummary(result) {
  let text = `Found ${result.sealCount} QRed seal${result.sealCount === 1 ? "" : "s"} across ${result.pagesWithSeals} of ${result.pageCount} PDF pages.`;
  if (result.originalPages?.length) text += ` Seal sheets refer to original page(s): ${result.originalPages.join(", ")}.`;
  if (result.missingPages.length) text += ` No readable seal on PDF page(s): ${result.missingPages.join(", ")}.`;
  if (result.failedPages.length) text += ` Could not finish PDF page(s): ${result.failedPages.map(page => page.pageNumber).join(", ")}.`;
  return text + pdfTextWarning(result);
}

export function pdfTextWarning({ hiddenTextPages, uncheckedTextPages }) {
  let warning = "";
  if (hiddenTextPages?.length) warning += ` Invisible text on PDF page(s) ${hiddenTextPages.join(", ")}. This can be a searchable scan. Check the visible page before relying on copied text.`;
  if (uncheckedTextPages?.length) warning += ` Invisible text check unavailable on PDF page(s) ${uncheckedTextPages.join(", ")}.`;
  return warning.trimEnd();
}

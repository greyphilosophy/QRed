import { PHOTO_SCAN_BUDGET_MS } from "./photoScanBudget.js";
import { scanQrImage, scanWatermarkPreview } from "./scanQrImage.js";
import { scanPageAlignedImage, scanPageAlignedPreview } from "./pageAlignedScan.js";
import { footerQrRegions, scanFooterSeals } from "./footerSealScan.js";
import { createRectifiedSealScanner, prepareCurvedPageScan } from "./rectifiedSealScan.js";
import { scanWatermarkRegions } from "./watermarkRegionScan.js";
import { pageScanQualityFeedback } from "./pageCaptureQuality.js";
import { isQRedEntryLink, qredPayloadFromScanResult } from "./qrPayload.js";
import { decodeSeal, qredTextFromPhotoScanResult, qredPayloadFromPhotoScanResult,
  qredTextFromScanResult } from "../qredVerifier.js";

export function qrScanAction(data, width, height, code, { returnPayload = false } = {}) {
  if (!code) return { status: "continue" };
  const text = returnPayload
    ? qredPayloadFromPhotoScanResult(data, width, height, code)
    : qredTextFromPhotoScanResult(data, width, height, code);
  return text && !isQRedEntryLink(text) ? { status: "found", text } : { status: "continue" };
}

export function qrFrameAction(image, code, options = {}) {
  const { data, width, height } = image;
  if (code?.codes) {
    const texts = code.codes.map(result => qrScanAction(data, width, height, result, options))
      .filter(action => action.status === "found").map(action => action.text);
    return texts.length ? { status: "found-multiple", texts } : { status: "continue" };
  }
  return qrScanAction(data, width, height, code, options);
}

// The same decoder serves a chosen photo and a manually captured camera frame.
// Browser callers run this synchronous work in photoScan.worker.js.
export function decodePhoto(image, { returnPayload = false, maxDurationMs = PHOTO_SCAN_BUDGET_MS,
  onProgress, onStage, sealOnly = false } = {}) {
  const { data, width, height } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || width * height > 80_000_000 || data?.length !== width * height * 4) {
    throw new Error("This photo cannot be scanned at its current size. Choose a smaller photo.");
  }
  // Stop between attempts when this photo's time allowance runs out.
  const started = performance.now(), deadline = started + maxDurationMs;
  const shouldContinue = () => performance.now() < deadline;
  // Report only fixed stage names and elapsed time, never document pixels,
  // decoded text or seal bytes. The caller can retain the last checkpoint
  // even if its watchdog has to terminate synchronous decoding mid-attempt.
  const reportStage = stage => onStage?.({ stage, elapsedMs: Math.max(0, Math.round(performance.now() - started)) });
  const attempt = (stage, run) => {
    reportStage(stage);
    return run();
  };
  const partials = new Set();
  let straightMapping;
  const singleOriginal = seal => {
    const decoded = decodeSeal(seal);
    return decoded?.total_chunks === 1 && !decoded.seal_sheet;
  };
  // A later complete seal must not discard chunks from another collected
  // record, including a sheet whose other pages still need to be read.
  const canReturnSingle = seal => singleOriginal(seal) &&
    (partials.size === 0 || (partials.size === 1 && partials.has(seal)));
  const keepPartial = seal => {
    if (!decodeSeal(seal) || partials.has(seal)) return;
    partials.add(seal);
    // Checkpoint recovered chunks before another synchronous attempt. The
    // worker watchdog can then stop a slow miss without losing useful data.
    onProgress?.({ status: "found-multiple", texts: [...partials] });
  };
  let checkedChunks = -1, collectionComplete = false;
  const haveAllChunks = () => {
    // This predicate is also a hot-path cancellation check. Reparse only when
    // a new chunk arrives, not on every row/marker sampled by a pixel reader.
    if (checkedChunks === partials.size) return collectionComplete;
    checkedChunks = partials.size;
    const chunks = [...partials].map(decodeSeal);
    collectionComplete = chunks.length > 0 && chunks.every(chunk => {
      const indexes = new Set(chunks.filter(other => other.document_id === chunk.document_id
        && other.version === chunk.version && other.total_chunks === chunk.total_chunks
        && other.multipart === chunk.multipart).map(other => other.chunk_number));
      return indexes.size === chunk.total_chunks;
    });
    return collectionComplete;
  };
  if (sealOnly) {
    // A close-up QR needs no page corners, watermark alignment or OCR image.
    const code = attempt("ordinary-qr", () => scanQrImage(data, width, height,
      { tryWatermark: false, shouldContinue }));
    const action = qrFrameAction(image, code, { returnPayload });
    return action.status !== "continue" ? action : { status: "feedback",
      message: "Move closer to one large seal, keep the whole QR and its white border visible, and avoid glare." };
  }
  if (returnPayload) {
    // A sheet of dark QR symbols needs no watermark alignment. Locate dense
    // regions cheaply, then give this preflight a small part of the budget.
    // Reserve the remaining budget for pale watermarks and other layouts.
    const sheetDeadline = started + Math.min(3000, maxDurationMs / 8);
    const sheetContinue = () => performance.now() < sheetDeadline;
    const regions = footerQrRegions(image, { shouldContinue: sheetContinue, maxAreaFraction: .8 });
    if (regions.length && sheetContinue()) {
      attempt("footer", () => scanFooterSeals(image, { regions, shouldContinue: sheetContinue, onSeal: keepPartial }));
      if ([...partials].some(seal => decodeSeal(seal).seal_sheet)) {
        // Once a sheet is confirmed, finish its remaining conventional codes
        // with the photo budget rather than starting watermark recovery.
        if (!sheetContinue() && shouldContinue()) attempt("footer", () => scanFooterSeals(image, { regions, shouldContinue, onSeal: keepPartial }));
        return { status: "found-multiple", texts: [...partials] };
      }
    }
    // A full-page watermark has predictable physical margins. Try those
    // grids directly from measured paper edges before searching for QR
    // corners. Keep this probe small; a miss must leave the established
    // alignment, compact-region and deep page-layout fallbacks available.
    const layoutDeadline = Math.min(deadline, performance.now() + Math.min(1500, maxDurationMs / 20));
    const predicted = shouldContinue() ? attempt("page-aligned-preview", () => scanPageAlignedPreview(image, {
      shouldContinue: () => performance.now() < layoutDeadline, onSeal: keepPartial,
    })) : [];
    for (const result of predicted) keepPartial(result.seal);
    if (predicted.length && haveAllChunks()) {
      const texts = [...partials];
      // A seal sheet may contain several independent pages. Its remaining
      // conventional symbols still need the normal collection pass.
      if (texts.every(text => !decodeSeal(text).seal_sheet)) {
        return texts.length === 1 && singleOriginal(texts[0]) ? { status: "found", text: texts[0] }
          : { status: "found-multiple", texts };
      }
    }
    // Try the measured whole-page grid before general-purpose QR location.
    // Reserve half the cooperative budget for other layouts if this misses.
    const scanRectified = createRectifiedSealScanner(image, { onMapping: measured => { straightMapping = measured; } });
    const fastDeadline = started + maxDurationMs / 2;
    const fast = shouldContinue() ? attempt("rectified-fast", () => scanRectified({
      searchRadius: 12, shouldContinue: () => performance.now() < fastDeadline,
    })) : null;
    if (canReturnSingle(fast?.seal)) return { status: "found", text: fast.seal };
    keepPartial(fast?.seal);
    const curved = shouldContinue() ? prepareCurvedPageScan(image, straightMapping, shouldContinue) : null;
    const tryCurved = fraction => {
      const end = Math.min(deadline, performance.now() + maxDurationMs * fraction);
      const result = attempt("curved-page", () => curved.scan({
        searchRadius: 12, shouldContinue: () => performance.now() < end,
      }));
      if (canReturnSingle(result?.seal)) return { status: "found", text: result.seal };
      keepPartial(result?.seal);
      return null;
    };
    if (curved?.preferred && shouldContinue()) {
      const action = tryCurved(.5);
      if (action) return action;
    }
    const preview = shouldContinue() ? attempt("watermark-preview", () => scanWatermarkPreview(data, width, height)) : null;
    const payload = preview && qredPayloadFromPhotoScanResult(data, width, height, preview);
    // A complete single-code seal can skip the expensive alignment search.
    // Navigation/ordinary QRs must not hide a watermark, and one chunk must
    // not stop recovery of a four-code page. Trust is checked by the normal
    // verification session after either decoding path returns its payload.
    if (canReturnSingle(payload)) return { status: "found", text: payload };
    keepPartial(payload);
    // This is a quick ordinary-code preflight, not a full-photo exhaustive
    // search. An indivisible 12 MP jsQR miss can otherwise consume the entire
    // watchdog before footer isolation or wider watermark recovery can run.
    // Keep dense-code evidence in the original photo for those later passes.
    const ordinaryDeadline = Math.min(deadline, performance.now() + maxDurationMs / 4);
    const ordinary = shouldContinue() ? attempt("ordinary-qr", () => scanQrImage(data, width, height,
      { tryRescaling: false, tryWatermark: false, maxAttempts: 2, maxScanPixels: 1_500_000, fastResize: true,
        shouldContinue: () => performance.now() < ordinaryDeadline })) : null;
    const ordinaryPayload = ordinary && qredPayloadFromPhotoScanResult(data, width, height, ordinary);
    if (canReturnSingle(ordinaryPayload)) return { status: "found", text: ordinaryPayload };
    keepPartial(ordinaryPayload);
    // Isolate adjacent dark footer symbols before the expensive watermark
    // fallback. Whole-frame finder triples can span two different symbols.
    const footer = shouldContinue() ? attempt("footer", () => scanFooterSeals(image, { shouldContinue, onSeal: keepPartial })) : [];
    const footerTexts = footer.map(qredPayloadFromScanResult).filter(text => decodeSeal(text));
    for (const text of footerTexts) keepPartial(text);
    const chunks = [...partials].map(decodeSeal);
    // One sheet may carry several independent signed pages. Collect all
    // conventional symbols we can see before returning the first record.
    if (chunks.some(chunk => chunk.seal_sheet)) return { status: "found-multiple", texts: [...partials] };
    // This is a collection shortcut, not authentication. The verification
    // session still checks assembled bytes and every signature normally.
    if (footerTexts.length && haveAllChunks()) return { status: "found-multiple", texts: [...partials] };
    // Compact pale seals and four-piece pages need their own regions, not a
    // whole-page finder triple. Reserve the wider fallbacks' time and stop
    // once every collected original-page transport is complete. This is still
    // only recovery: the caller authenticates the actual bytes normally.
    const regionStarted = performance.now();
    const regionDeadline = Math.min(deadline, regionStarted +
      Math.min(maxDurationMs / 4, (deadline - regionStarted) / 2));
    const regional = shouldContinue() ? attempt("watermark-regions", () => scanWatermarkRegions(image, {
      pageMapping: straightMapping, onSeal: keepPartial,
      shouldContinue: () => performance.now() < regionDeadline && !haveAllChunks(),
    })) : [];
    for (const result of regional) keepPartial(result.seal);
    if (haveAllChunks()) {
      const texts = [...partials];
      return texts.length === 1 && singleOriginal(texts[0]) ? { status: "found", text: texts[0] }
        : { status: "found-multiple", texts };
    }
    if (curved && !curved.preferred && shouldContinue()) {
      const action = tryCurved(1 / 3);
      if (action) return action;
    }
    // Retain the original wider alignment search for larger print distortions.
    const rectified = shouldContinue() ? attempt("rectified-wide", () => scanRectified({ shouldContinue })) : null;
    if (canReturnSingle(rectified?.seal)) return { status: "found", text: rectified.seal };
    keepPartial(rectified?.seal);
    const aligned = shouldContinue() ? attempt("page-aligned", () => scanPageAlignedImage(image,
      { deep: true, shouldContinue, onSeal: keepPartial })) : [];
    const texts = [...new Set([...aligned.map(result => result.seal), ...partials])];
    if (texts.length) return { status: "found-multiple", texts };
  }
  const code = shouldContinue() ? attempt("general-qr", () => scanQrImage(data, width, height,
    { shouldContinue, ...(onStage ? { onStage: reportStage } : {}) })) : null;
  if (code?.codes) return qrFrameAction(image, code, { returnPayload });
  if (!code) return { status: "feedback", message: pageScanQualityFeedback(image, straightMapping) ||
    "No readable seal found. Include all four page corners against a contrasting background, hold steady, and avoid glare. For footer seals, try framing the individual QR instead." };
  const text = qredTextFromScanResult(code);
  if (isQRedEntryLink(text)) {
    return { status: "feedback", message: "That code opens qred.org. Include the full printed page against a contrasting background for its pale watermark, or frame an individual larger footer seal." };
  }
  return qrScanAction(data, width, height, code, { returnPayload });
}

import { PHOTO_SCAN_BUDGET_MS } from "./photoScanBudget.js";
import { scanQrImage, scanWatermarkPreview } from "./scanQrImage.js";
import { createPageAlignedScanner } from "./pageAlignedScan.js";
import { footerQrRegions, scanFooterSeals } from "./footerSealScan.js";
import { createRectifiedSealScanner, prepareCurvedPageScan } from "./rectifiedSealScan.js";
import { paleWatermarkRegions, scanWatermarkRegions } from "./watermarkRegionScan.js";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import { assessPageLayout, promotedPhotoMethods } from "./photoScanPlan.js";
import { scanDecisionDiagnostic } from "./photoScanDiagnostics.js";
import { pageScanQualityFeedback } from "./pageCaptureQuality.js";
import { isQRedEntryLink, isQRedSealText, qredPayloadFromScanResult } from "./qrPayload.js";
import { decodeSeal, qredTextFromPhotoScanResult, qredPayloadFromPhotoScanResult,
  qredTextFromScanResult } from "../qredVerifier.js";

export function qrScanAction(data, width, height, code, { returnPayload = false } = {}) {
  if (!code) return { status: "continue" };
  // A declared QRed URL whose body failed structural validation must not
  // sneak back through the ordinary-QR display-text fallback.
  if (returnPayload && isQRedSealText(code.data) && !qredPayloadFromScanResult(code)) return { status: "continue" };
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
export function* createPhotoScan(image, { returnPayload = false, maxDurationMs = PHOTO_SCAN_BUDGET_MS,
  onProgress, onStage, onDecision, sealOnly = false } = {}) {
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
  const reportDecision = (stage, decision, reason) => {
    if (!onDecision) return;
    const value = scanDecisionDiagnostic({ stage, decision, reason,
      elapsedMs: Math.max(0, Math.round(performance.now() - started)) });
    if (value) onDecision(value);
  };
  const reportOutcome = (stage, recovered, interrupted, assessment) => {
    if (recovered) reportDecision(stage, "recovered", "recovered");
    else if (interrupted || assessment?.status === "interrupted") reportDecision(stage, "interrupted", "deadline");
    else if (assessment?.status === "unavailable") reportDecision(stage, "unavailable", assessment.reason);
    else reportDecision(stage, "miss", assessment?.reason ?? "decode-miss");
  };
  const partials = new Set(), rejected = new Set(), examined = new Set();
  // Examined multipart readings remain available for reassembly. Ask later
  // optical passes for alternatives instead of returning those same bytes
  // again; only resolved invalid alternatives enter the rejected set.
  const acceptPayload = seal => !rejected.has(seal) && !examined.has(seal);
  let straightMapping;
  const singleOriginal = seal => {
    const decoded = decodeSeal(seal);
    return acceptPayload(seal) && decoded?.total_chunks === 1 && !decoded.seal_sheet;
  };
  // A later complete seal must not discard chunks from another collected
  // record, including a sheet whose other pages still need to be read.
  const canReturnSingle = seal => singleOriginal(seal) &&
    (partials.size === 0 || (partials.size === 1 && partials.has(seal)));
  const keepPartial = seal => {
    if (rejected.has(seal) || !decodeSeal(seal) || partials.has(seal)) return;
    partials.add(seal);
    // Checkpoint recovered chunks before another synchronous attempt. The
    // worker watchdog can then stop a slow miss without losing useful data.
    onProgress?.({ status: "found-multiple", texts: [...partials] });
  };
  let checkedChunks = -1, collectionComplete = false, examinedCollectionSize = -1;
  const haveAllChunks = () => {
    // This predicate is also a hot-path cancellation check. Reparse only when
    // a new chunk arrives, not on every row/marker sampled by a pixel reader.
    if (examinedCollectionSize === partials.size) return false;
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
  const originalCollectionComplete = () => haveAllChunks() &&
    [...partials].every(seal => !decodeSeal(seal).seal_sheet);
  const originalCollectionAction = () => {
    if (!originalCollectionComplete()) return null;
    const texts = [...partials];
    return texts.length === 1 && singleOriginal(texts[0]) ? { status: "found", text: texts[0] }
      : { status: "found-multiple", texts };
  };
  // Suspend only between optical stages. An async worker can reject a complete
  // candidate and resume this same image/preparation under the original clock.
  // Rejected alternatives never become multipart collection members.
  let retryMultipart = false;
  function* acceptAction(action) {
    const decision = yield action;
    retryMultipart = decision?.retryMultipart === true;
    if (retryMultipart) {
      const retained = new Set(decision.texts);
      for (const seal of action.texts || [action.text]) {
        if (!retained.has(seal)) { rejected.add(seal); partials.delete(seal); }
      }
      for (const seal of decision.texts) keepPartial(seal);
      for (const seal of decision.skipPayloads) examined.add(seal);
      examinedCollectionSize = partials.size;
      checkedChunks = -1;
      return false;
    }
    if (decision) return true;
    for (const seal of action.texts || [action.text]) {
      rejected.add(seal); partials.delete(seal);
    }
    checkedChunks = -1;
    return false;
  }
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
      reportDecision("footer", "promising", "dark-regions");
      const earlyFooter = attempt("footer", () => scanFooterSeals(image, { regions, shouldContinue: sheetContinue, onSeal: keepPartial }));
      for (const code of earlyFooter) keepPartial(qredPayloadFromScanResult(code));
      reportOutcome("footer", earlyFooter.length > 0, performance.now() >= sheetDeadline);
      if ([...partials].some(seal => decodeSeal(seal).seal_sheet)) {
        // Once a sheet is confirmed, finish its remaining conventional codes
        // with the photo budget rather than starting watermark recovery.
        if (!sheetContinue() && shouldContinue()) attempt("footer", () => scanFooterSeals(image, { regions, shouldContinue, onSeal: keepPartial }));
        return { status: "found-multiple", texts: [...partials] };
      }
      // A complete original read from a measured dark crop needs no further
      // watermark search. Authentication still belongs to the verifier.
      const complete = originalCollectionAction();
      if (complete && (yield* acceptAction(complete))) return complete;
    }
    const preparation = createPhotoScanPreparation(image);
    const alignedScanner = createPageAlignedScanner(image, { preparation, acceptPayload });
    // Inspection and the first direct read share an allowance and retained
    // preparation. Public-pattern scores rank grids, not payload validity.
    const layoutDeadline = Math.min(deadline, performance.now() + Math.min(1500, maxDurationMs / 20));
    const inspected = shouldContinue() ? attempt("scan-evidence", () => alignedScanner.inspect({
      shouldContinue: () => performance.now() < layoutDeadline,
    })) : { status: "interrupted" };
    const layout = assessPageLayout(inspected);
    reportDecision("page-aligned-preview", layout.decision, layout.reason);
    let pagePreviewAttempted = false;
    const tryPagePreview = end => {
      if (!shouldContinue() || performance.now() >= end) return null;
      pagePreviewAttempted = true;
      const predicted = attempt("page-aligned-preview", () => alignedScanner.scan({
        deep: false, fullPageOnly: true, maxAttempts: 2,
        shouldContinue: () => performance.now() < end, onSeal: keepPartial,
      }));
      for (const result of predicted) keepPartial(result.seal);
      reportOutcome("page-aligned-preview", predicted.length > 0, performance.now() >= end);
      return predicted.length ? originalCollectionAction() : null;
    };
    // Unknown inspection keeps the established early probe. Completed weak
    // evidence defers it; the deep/quadrant fallback remains independent.
    if (layout.decision === "promising" || inspected.status === "interrupted") {
      const action = tryPagePreview(layoutDeadline);
      if (action && (yield* acceptAction(action))) return action;
    }

    let curved = null, regionsEvidence = { status: "interrupted", regions: [] };
    if (shouldContinue()) attempt("scan-evidence", () => {
      const evidenceEnd = Math.min(deadline, performance.now() + Math.min(500, maxDurationMs / 40));
      let interrupted = false;
      const evidenceContinue = () => {
        if (performance.now() >= evidenceEnd) interrupted = true;
        return !interrupted;
      };
      const paper = preparation.paper(evidenceContinue);
      if (paper.status === "ready") straightMapping = paper.mapping;
      if (evidenceContinue()) curved = prepareCurvedPageScan(image, straightMapping, evidenceContinue, { preparation });
      if (!evidenceContinue()) return;
      // Strong public full-page patterns already point to alignment after a
      // direct sampling miss. Avoid paying for unrelated compact discovery
      // until that explanation has been tried; the later pass still finds it.
      if (layout.decision === "promising" && !partials.size) return;
      const patches = paleWatermarkRegions(image, { shouldContinue: evidenceContinue });
      // A timed-out empty discovery must be retried by the later reader.
      if (evidenceContinue()) regionsEvidence = { status: "ready", regions: patches };
    });

    const scanRectified = createRectifiedSealScanner(image,
      { preparation, onMapping: measured => { straightMapping = measured; } });
    let curvedAttempted = false, curvedInterrupted = false;
    const tryCurved = (fraction, promoted = false) => {
      if (!curved || !shouldContinue()) return null;
      curvedAttempted = true;
      const end = Math.min(deadline, performance.now() + (promoted
        ? Math.min(8000, maxDurationMs / 6) : maxDurationMs * fraction));
      const result = attempt("curved-page", () => curved.scan({
        searchRadius: 12, shouldContinue: () => performance.now() < end,
      }));
      curvedInterrupted = performance.now() >= end;
      reportOutcome("curved-page", Boolean(result?.seal), curvedInterrupted, curved.scan.assessment?.());
      if (canReturnSingle(result?.seal)) return { status: "found", text: result.seal };
      keepPartial(result?.seal);
      return originalCollectionAction();
    };

    let regionalAttempted = false, regionalInterrupted = false;
    const tryRegional = (promoted = false) => {
      if (!shouldContinue()) return null;
      regionalAttempted = true;
      const regionStarted = performance.now();
      const allowance = promoted ? Math.min(8000, maxDurationMs / 6) : maxDurationMs / 4;
      const regionDeadline = Math.min(deadline, regionStarted + Math.min(allowance, (deadline - regionStarted) / 2));
      const regional = attempt("watermark-regions", () => scanWatermarkRegions(image, {
        pageMapping: straightMapping, preparation, onSeal: keepPartial,
        ...(regionsEvidence.status === "ready" ? { regions: regionsEvidence.regions } : {}),
        shouldContinue: () => performance.now() < regionDeadline && !originalCollectionComplete(),
      }));
      for (const result of regional) keepPartial(result.seal);
      const action = originalCollectionAction();
      regionalInterrupted = !action && performance.now() >= regionDeadline;
      reportOutcome("watermark-regions", regional.length > 0, regionalInterrupted);
      return action;
    };

    let ordinaryAttempted = false;
    const tryOrdinary = () => {
      if (!shouldContinue()) return null;
      ordinaryAttempted = true;
      const ordinaryDeadline = Math.min(deadline, performance.now() + maxDurationMs / 4);
      const ordinary = attempt("ordinary-qr", () => scanQrImage(data, width, height,
        { tryRescaling: false, tryWatermark: false, maxAttempts: 2, maxScanPixels: 1_500_000, fastResize: true,
          shouldContinue: () => performance.now() < ordinaryDeadline }));
      const payload = qredPayloadFromScanResult(ordinary);
      reportOutcome("ordinary-qr", Boolean(decodeSeal(payload)), performance.now() >= ordinaryDeadline);
      if (canReturnSingle(payload)) return { status: "found", text: payload };
      keepPartial(payload);
      return originalCollectionAction();
    };

    for (const method of promotedPhotoMethods({ page: inspected, curved, regions: regionsEvidence,
      remainingChunks: partials.size > 0 && !haveAllChunks() })) {
      if (!shouldContinue()) break;
      reportDecision(method.stage, method.decision, method.reason);
      const action = method.stage === "curved-page" ? tryCurved(1 / 6, true)
        : method.stage === "watermark-regions" ? tryRegional(true) : tryOrdinary();
      if (action && (yield* acceptAction(action))) return action;
    }

    // An interrupted promoted pass stays eligible later. A completed miss
    // is not repeated with identical parameters just because its old slot
    // is reached. Wider/deeper configurations keep their own opportunities.
    const fastDeadline = started + maxDurationMs / 2;
    const fastAttempted = shouldContinue() && performance.now() < fastDeadline;
    const fast = fastAttempted ? attempt("rectified-fast", () => scanRectified({
      searchRadius: 12, shouldContinue: () => performance.now() < fastDeadline,
    })) : null;
    if (fastAttempted) reportOutcome("rectified-fast", Boolean(fast?.seal), performance.now() >= fastDeadline, scanRectified.assessment?.());
    if (canReturnSingle(fast?.seal)) {
      const action = { status: "found", text: fast.seal };
      if (yield* acceptAction(action)) return action;
    }
    keepPartial(fast?.seal);
    if (!curved && shouldContinue()) curved = prepareCurvedPageScan(image, straightMapping, shouldContinue, { preparation });
    if (curved?.preferred && !curvedAttempted && shouldContinue()) {
      const action = tryCurved(.5);
      if (action && (yield* acceptAction(action))) return action;
    }
    const previewAttempted = shouldContinue();
    const preview = previewAttempted ? attempt("watermark-preview", () => scanWatermarkPreview(data, width, height)) : null;
    const payload = qredPayloadFromScanResult(preview);
    if (previewAttempted) reportOutcome("watermark-preview", Boolean(decodeSeal(payload)), !shouldContinue());
    // A complete single-code seal can skip the expensive alignment search.
    // Navigation/ordinary QRs must not hide a watermark, and one chunk must
    // not stop recovery of a four-code page. Trust is checked by the normal
    // verification session after either decoding path returns its payload.
    if (canReturnSingle(payload)) {
      const action = { status: "found", text: payload };
      if (yield* acceptAction(action)) return action;
    }
    keepPartial(payload);
    if (!regionalAttempted && partials.size && !haveAllChunks()) {
      reportDecision("watermark-regions", "promising", "remaining-chunks");
      const action = tryRegional(true);
      if (action && (yield* acceptAction(action))) return action;
    }
    // This is a quick ordinary-code preflight, not a full-photo exhaustive
    // search. An indivisible 12 MP jsQR miss can otherwise consume the entire
    // watchdog before footer isolation or wider watermark recovery can run.
    // Keep dense-code evidence in the original photo for those later passes.
    if (!ordinaryAttempted) {
      const action = tryOrdinary();
      if (action && (yield* acceptAction(action))) return action;
    }
    // Isolate adjacent dark footer symbols before the expensive watermark
    // fallback. Whole-frame finder triples can span two different symbols.
    const footerAttempted = shouldContinue();
    const footer = footerAttempted ? attempt("footer", () => scanFooterSeals(image, { shouldContinue, onSeal: keepPartial })) : [];
    const footerTexts = footer.map(qredPayloadFromScanResult).filter(text => decodeSeal(text));
    for (const text of footerTexts) keepPartial(text);
    if (footerAttempted) reportOutcome("footer", footerTexts.length > 0, !shouldContinue());
    const chunks = [...partials].map(decodeSeal);
    // One sheet may carry several independent signed pages. Collect all
    // conventional symbols we can see before returning the first record.
    if (chunks.some(chunk => chunk.seal_sheet)) return { status: "found-multiple", texts: [...partials] };
    // This is a collection shortcut, not authentication. The verification
    // session still checks assembled bytes and every signature normally.
    if (footerTexts.length && haveAllChunks()) {
      const action = { status: "found-multiple", texts: [...partials] };
      if (yield* acceptAction(action)) return action;
    }
    // Compact pale seals and four-piece pages need their own regions, not a
    // whole-page finder triple. Reserve the wider fallbacks' time and stop
    // once every collected original-page transport is complete. This is still
    // only recovery: the caller authenticates the actual bytes normally.
    if (!regionalAttempted || regionalInterrupted) {
      const action = tryRegional();
      if (action && (yield* acceptAction(action))) return action;
    }
    if (curved && (!curvedAttempted || curvedInterrupted) && shouldContinue()) {
      const action = tryCurved(1 / 3);
      if (action && (yield* acceptAction(action))) return action;
    }
    if (!pagePreviewAttempted && inspected.status !== "unavailable" && shouldContinue()) {
      const action = tryPagePreview(Math.min(deadline, performance.now() + Math.min(1500, maxDurationMs / 20)));
      if (action && (yield* acceptAction(action))) return action;
    }
    // Retain the original wider alignment search for larger print distortions.
    const wideAttempted = shouldContinue();
    const rectified = wideAttempted ? attempt("rectified-wide", () => scanRectified({ shouldContinue })) : null;
    if (wideAttempted) reportOutcome("rectified-wide", Boolean(rectified?.seal), !shouldContinue(), scanRectified.assessment?.());
    if (canReturnSingle(rectified?.seal)) {
      const action = { status: "found", text: rectified.seal };
      if (yield* acceptAction(action)) return action;
    }
    keepPartial(rectified?.seal);
    // A parseable chunk can still fail the assembled digest. Two bounded
    // retries use this same measured page/preparation and the same deadline,
    // retaining correct earlier pieces while excluding already-seen readings
    // from the optical search. No expected document text enters the decoder.
    for (let pass = 0; pass < 3; pass++) {
      const alignedAttempted = shouldContinue();
      const aligned = alignedAttempted ? attempt("page-aligned", () => alignedScanner.scan(
        { deep: true, shouldContinue, onSeal: keepPartial })) : [];
      for (const result of aligned) keepPartial(result.seal);
      if (alignedAttempted) reportOutcome("page-aligned", aligned.length > 0, !shouldContinue());
      const texts = [...new Set([...aligned.map(result => result.seal), ...partials])]
        .filter(seal => !rejected.has(seal));
      if (!texts.length) break;
      const action = { status: "found-multiple", texts };
      if (yield* acceptAction(action)) return action;
      if (!retryMultipart || !shouldContinue()) break;
    }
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

// Existing synchronous callers accept the first structurally valid optical
// result. The photo worker uses decodePhotoWithRecovery to check available
// signatures between these same stages before deciding to stop.
export function decodePhoto(image, options) {
  const scan = createPhotoScan(image, options);
  try {
    const first = scan.next();
    return first.value;
  } finally { scan.return(); }
}

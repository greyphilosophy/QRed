// Session-only timing checkpoints. Never include pixels, payloads, exception
// text, camera identifiers or arbitrary decoder strings in these diagnostics.
const STAGE_LABELS = Object.freeze({
  "scan-evidence": "checking likely seal layouts",
  "page-aligned-preview": "checking the full-page watermark position",
  "rectified-fast": "finding the page grid",
  "watermark-preview": "checking the watermark",
  "ordinary-qr": "reading conventional QR codes",
  footer: "checking footer seals",
  "watermark-regions": "reading separate watermark regions",
  "curved-page": "following the curved page edges",
  "rectified-wide": "refining the page grid",
  "page-aligned": "checking page layouts",
  "general-qr": "trying other QR reads",
  "qr-full-detail": "checking full-detail QR pixels",
  "qr-rescaled": "checking QR codes at other sizes",
  "qr-filtered": "reading filtered watermark pixels",
  "qr-modules": "checking individual QR modules",
});

const DECISIONS = new Set(["promising", "uncertain", "unavailable", "recovered", "miss", "interrupted"]);
const REASONS = new Set(["no-page", "inspection-interrupted", "no-full-page-grid", "page-patterns",
  "weak-page-patterns", "remaining-chunks", "curved-outline", "compact-regions", "dark-regions",
  "default-order", "recovered", "decode-miss", "deadline", "no-grid", "alignment-miss", "sampling-miss"]);

// Optional developer diagnostics remain separate from worker/UI progress.
// Never forward preparation objects, image coordinates, pixels or payloads.
export function scanDecisionDiagnostic(value) {
  const stage = scanStageDiagnostic(value);
  return stage && DECISIONS.has(value.decision) && REASONS.has(value.reason)
    ? { ...stage, decision: value.decision, reason: value.reason } : null;
}

export function scanStageDiagnostic(value) {
  if (!value || typeof value.stage !== "string" || !Object.hasOwn(STAGE_LABELS, value.stage)
    || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 || value.elapsedMs > 600_000) return null;
  return { stage: value.stage, elapsedMs: Math.round(value.elapsedMs) };
}

export function scanStageLabel(value) {
  const diagnostic = scanStageDiagnostic(value);
  return diagnostic ? STAGE_LABELS[diagnostic.stage] : null;
}

export function scanStageFeedback(value) {
  const diagnostic = scanStageDiagnostic(value);
  if (!diagnostic) return "";
  return ` Last reported step: ${STAGE_LABELS[diagnostic.stage]} (${(diagnostic.elapsedMs / 1000).toFixed(1)} s into decoding).`;
}

import { scanStageDiagnostic } from "./photoScanDiagnostics.js";

// Strict metadata allowlist; no payload, OCR text, key, URL, pixel, device ID or
// raw exception ever enters this object. The session lives in memory only.
const STATUSES = new Set(["found", "found-multiple", "feedback", "pending", "continue", "incomplete"]);
const ERRORS = new Set(["camera", "capture", "scan-worker"]);
const MAX_EVENTS = 60;

export function scanDiagnosticModeEnabled(search) {
  const query = typeof search === "string" ? search
    : typeof window === "undefined" ? "" : window.location.search;
  return new URLSearchParams(query).get("qredDebug") === "1";
}

export function createScanDiagnosticReport() {
  const events = [];
  function add(event) {
    events.push(event);
    if (events.length > MAX_EVENTS) events.shift();
  }
  return {
    recordStage(raw) {
      const stage = scanStageDiagnostic(raw);
      if (stage) add({ type: "stage", ...stage });
    },
    recordResult(raw) {
      if (!raw || !STATUSES.has(raw.status)) return;
      add({ type: "result", status: raw.status, timedOut: raw.timedOut === true });
    },
    recordError(code) {
      if (ERRORS.has(code)) add({ type: "error", code });
    },
    snapshot() {
      return { schema: "qred-scan-diagnostics-v1", mode: "local-opt-in",
        evidence: "metadata-only", events: events.map(event => ({ ...event })) };
    },
  };
}

export function downloadScanDiagnosticReport(report) {
  if (!report || typeof document === "undefined") return;
  const blob = new Blob([JSON.stringify(report.snapshot(), null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "qred-scan-diagnostics.json";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Release the object URL after the browser has processed the click.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

import { useEffect, useImperativeHandle, useState, useSyncExternalStore } from "react";
import { createPdfFileCheck } from "./pdfFileCheck.js";
import "./pdfSealInput.css";

export function PdfSealInput({ check: providedCheck, session = 0, controlsRef, onActivity, onStateChange, hideStatus = false }) {
  const [ownedCheck] = useState(() => providedCheck || createPdfFileCheck());
  const check = providedCheck || ownedCheck;
  const { busy, status } = useSyncExternalStore(check.subscribe, check.getSnapshot);
  useEffect(() => { onStateChange?.({ busy, status }); }, [busy, status, onStateChange]);
  useEffect(() => { check.clear(); return () => check.clear(); }, [check, session]);
  useEffect(() => () => { if (!providedCheck) check.dispose(); }, [check, providedCheck]);

  function openFile(file) {
    if (!file) return;
    onActivity?.();
    return check.openFile(file);
  }
  useImperativeHandle(controlsRef, () => ({ openFile, stop: () => check.cancel() }));
  function openPdf(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    return openFile(file);
  }
  return <div className="pdf-seal-input">
    <label htmlFor="verify-pdf">Open PDF to verify</label>
    <input id="verify-pdf" type="file" accept=".pdf,application/pdf" onChange={openPdf} />
    <p>Opening a PDF starts a new document check. Its file proof and printed seals are checked on this device. PDFs without a verified file proof continue through page-text comparison.</p>
    {!hideStatus && busy && <button className="btn btn-secondary" type="button" onClick={() => check.cancel()}>Stop reading PDF</button>}
    {!hideStatus && status && <p role="status" aria-live="polite">{status}</p>}
  </div>;
}

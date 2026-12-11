import { isLicenseBarcode } from "../qr/qrPayload.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_SCAN_PHOTO_BYTES, snapshotScanPhoto } from "../verifier/scanPhotos.js";

async function captureFrame(frame) {
  if (!frame?.width || !frame.height) return null;
  try {
    const file = await snapshotScanPhoto(frame);
    return file.size && file.size <= MAX_SCAN_PHOTO_BYTES ? file : null;
  } catch { return null; }
}

export function useBirthCredential() {
  const [credential, setCredential] = useState(null);
  const revision = useRef(0);
  const clearCredential = useCallback(() => {
    revision.current++;
    setCredential(null);
  }, []);
  useEffect(() => () => { revision.current++; }, []);

  const checkCredential = useCallback(async (text, frame) => {
    const id = ++revision.current;
    setCredential({ id, state: "checking" });
    const [file, verifier] = await Promise.all([captureFrame(frame), import("./verify.js").catch(() => null)]);
    if (id !== revision.current) return;
    if (!verifier) {
      setCredential({ id, state: "unavailable" });
      return;
    }
    try {
      const result = isLicenseBarcode(text) ? await verifier.verifyLicenseCredential(text) : await verifier.verifyBirthCredential(text);
      if (id !== revision.current) return;
      setCredential(result.proofValid === true
        ? { id, state: "signed", result, frame: file }
        : result.noCredential ? { id, state: "no-credential" }
          : result.proofValid === null ? { id, state: "missing-key", result } : { id, state: "invalid" });
    } catch {
      if (id === revision.current) setCredential({ id, state: "unsupported" });
    }
  }, []);
  return { credential, checkCredential, clearCredential };
}

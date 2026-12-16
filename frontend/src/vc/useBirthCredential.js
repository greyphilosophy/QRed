import { isLicenseBarcode } from "../qr/qrPayload.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { getRegistrySnapshot } from "../registry/sync.js";
import { credentialPlan, publishedKey } from "./issuerKey.js";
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
      const verify = isLicenseBarcode(text) ? verifier.verifyLicenseCredential : verifier.verifyBirthCredential;
      const result = await verify(text);
      if (id !== revision.current) return;
      if (result.missingSignature) {
        setCredential({ id, state: "missing-signature" });
        return;
      }
      if (result.noCredential) {
        setCredential({ id, state: "no-credential", barcodeFields: result.barcodeFields });
        return;
      }
      if (result.recoveredMismatch || result.signerMismatch || result.revokedSigner) {
        setCredential({ id, state: result.revokedSigner ? "revoked-signer" : "unmatched-key" });
        return;
      }
      if (result.printed) {
        const review = checked => setCredential({ id, state: "signed", result: checked });
        if (result.proofValid) return review(result);
        let checking = false;
        async function onCertificates(files) {
          if (checking || revision.current !== id) return;
          checking = true;
          setCredential(current => ({ ...current, busy: true, error: false }));
          const checked = await result.checkCertificates(files).catch(() => null);
          checking = false;
          if (revision.current !== id) return;
          if (checked?.revokedSigner) setCredential({ id, state: "revoked-signer" });
          else if (checked?.proofValid) review(checked);
          else setCredential(current => ({ ...current, busy: false, error: true }));
        }
        setCredential({ id, state: "missing-key", result, onCertificates });
        return;
      }
      async function onKeys(keys, plan, signal) {
        const snapshot = getRegistrySnapshot();
        const current = () => id === revision.current && !signal.aborted && getRegistrySnapshot()?.version === snapshot?.version;
        if (!current()) return false;
        const key = await publishedKey(result, snapshot, keys, plan);
        if (!current() || !key) return false;
        const checked = result.proofValid ? result : await verify(text, snapshot, keys);
        if (!current() || checked.proofValid === null) return false;
        setCredential(checked.proofValid
          ? { id, state: "signed", frame: file, result: { ...checked, source: key.source } }
          : { id, state: "invalid" });
        return checked.proofValid;
      }
      const lookup = credentialPlan(result, getRegistrySnapshot()) ? onKeys : undefined;
      setCredential(result.proofValid === true
        ? { id, state: "signed", result, frame: file, onKeys: lookup }
        : result.proofValid === null ? { id, state: "missing-key", result, onKeys: lookup } : { id, state: "invalid" });
    } catch {
      if (id === revision.current) setCredential({ id, state: "unsupported" });
    }
  }, []);
  return { credential, checkCredential, clearCredential };
}

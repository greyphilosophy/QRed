import { useEffect, useRef, useState } from "react";
import { readCameraPhotoFile } from "../qr/cameraPhoto.js";
import { scanPhotoInWorker } from "../qr/photoScanClient.js";
import { MAX_SCAN_PHOTO_BYTES } from "../verifier/scanPhotos.js";

async function readBarcode(file, signal) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || /\.zip$/i.test(file.name) ||
      !file.size || file.size > MAX_SCAN_PHOTO_BYTES) return null;
  const canvas = document.createElement("canvas");
  try {
    const image = await readCameraPhotoFile(file, canvas, { signal, requireHighResolution: false });
    if (!image) return null;
    const action = await scanPhotoInWorker(image, { signal, returnPayload: true });
    return action.status === "found" ? action.text : null;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function CardSet() {
  const [expected, setExpected] = useState("");
  const [result, setResult] = useState({ count: 0 });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const work = useRef(null);
  const session = useRef(null);
  useEffect(() => () => {
    work.current?.abort();
    session.current = null;
  }, []);

  function clear() {
    work.current?.abort();
    work.current = session.current = null;
    setBusy(false);
    setError("");
    setExpected("");
    setResult({ count: 0 });
  }

  async function read(file) {
    if (!file || work.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    work.current = controller;
    setError("");
    setBusy(true);
    try {
      const { startKeyCheck } = await import("./printedKeyRecovery.js");
      signal.throwIfAborted();
      session.current ??= startKeyCheck(expected);
      const text = await readBarcode(file, signal);
      signal.throwIfAborted();
      if (!text) {
        setError("Choose a clear JPEG, PNG or WebP with one barcode, up to 32 MiB.");
        if (!result.count) session.current = null;
        return;
      }
      const next = await session.current(text);
      signal.throwIfAborted();
      if (next.mismatch) {
        clear();
        setError("The independent fingerprint did not match. The candidate was discarded.");
        return;
      }
      if (next.count === 3) session.current = null;
      setResult(next);
    } catch {
      if (signal.aborted) return;
      clear();
      setError("Could not confirm one key. Start again with three different, compatible cards from the same issuer.");
    } finally {
      if (work.current === controller) {
        work.current = null;
        setBusy(false);
      }
    }
  }

  const valid = !expected || /^[a-f0-9]{64}$/i.test(expected.replace(/[: ]/g, ""));
  return <div className="qred-card-key">
    <p>Use three different, independently sourced cards from one issuer, with permission.
      This checks older P-256 license barcodes. The first two identify a possible key. The third checks it separately.</p>
    <p>Photos stay on this device. QRed never saves or enrolls the candidate. Anyone can sign three cards with a key they control.</p>
    {result.count < 3 ? <>
      {!result.count && <label>Independent SHA-256 fingerprint (optional)
        <input type="text" autoComplete="off" spellCheck={false} disabled={busy} maxLength={100}
          value={expected} onChange={event => setExpected(event.target.value)} />
      </label>}
      {!valid && <p role="alert">Enter 64 hexadecimal digits or leave the fingerprint blank.</p>}
      <label>Choose card {result.count + 1} barcode photo
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || !valid} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void read(file);
        }} />
      </label>
      <p role="status">{busy ? "Checking on this device…" : result.count + " of 3 cards checked"}</p>
    </> : <>
      <p role="status"><strong>Three signatures match one key. Issuer authority unconfirmed.</strong></p>
      <p>{result.compared ? "The fingerprint matches the value you supplied." : "No independent fingerprint was supplied."}
        {result.known && " This key is already listed in QRed."} Confirm the fingerprint with the issuer before relying on it.</p>
      <p>Issuer number {result.iin} · Field {result.field}</p>
      <p>SHA-256 fingerprint<code>{result.digest}</code></p>
      <p>Candidate public key (compressed P-256)<code>{result.point}</code></p>
    </>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="qred-secondary-action" onClick={clear}>Clear key check</button>
  </div>;
}

export function PrintedKeyCheck() {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Check a printed license signing key</summary>
    {open && <CardSet />}
  </details>;
}

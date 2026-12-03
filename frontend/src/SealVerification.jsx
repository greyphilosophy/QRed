import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { preparePhotoScanner, scanPhotoInWorker } from "./qr/photoScanClient.js";
import { readCameraPhotoFile, cameraCaptureFeedback } from "./qr/cameraPhoto.js";
import { decodeSeal } from "./qredVerifier.js";
import { isQRedEntryLink } from "./qr/qrPayload.js";
import { readVerificationKeyFile } from "./signingKeys.js";
import { createVerificationSession, collectionProgressMessage } from "./verifier/verificationSession.js";
import { createPageTextChecks } from "./verifier/pageTextChecks.js";
import { PhotoTextVerification } from "./verifier/PhotoTextVerification.jsx";
import { createScanPhotoCollection } from "./verifier/scanPhotos.js";
import { PdfSealInput } from "./verifier/PdfSealInput.jsx";
import { authProvider } from "./authProviders.js";
import { PhotoScanProgress, usePhotoScanProgress } from "./qr/PhotoScanProgress.jsx";
import { createPdfFileCheck } from "./verifier/pdfFileCheck.js";

export function useSealVerification() {
  const [collection] = useState(createVerificationSession);
  const [textChecks] = useState(createPageTextChecks);
  const [scanning, setScanningState] = useState(false);
  const snapshot = useSyncExternalStore(collection.subscribe, collection.getSnapshot);
  const [publicKey, setPublicKeyState] = useState("");
  const publicKeyRef = useRef("");
  const [notice, setNotice] = useState("");
  const [hasActivity, setHasActivity] = useState(false);
  const [scanImages, setScanImages] = useState({ photos: [], notice: "" });
  const [photoCollection] = useState(() => createScanPhotoCollection(setScanImages));
  const captureEpoch = useRef(0);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const [pdfFileCheck] = useState(() => createPdfFileCheck({ getPublicKey: () => publicKeyRef.current,
    onBegin: () => {
      captureEpoch.current += 1; setSourceEpoch(captureEpoch.current);
      textChecks.clear(); photoCollection.clear(); collection.reset();
      setHasActivity(true); setNotice(""); setScanningState(false);
    },
    onComplete: ({ seals, results, images }) => {
      photoCollection.adopt(images); photoCollection.bindResults(results);
      collection.acceptVerified(seals, results);
    },
  }));
  const pdfCheck = useSyncExternalStore(pdfFileCheck.subscribe, pdfFileCheck.getSnapshot);
  const beginPhotoCheck = useCallback(() => {
    if (pdfFileCheck.hasSource()) { pdfFileCheck.clear(); textChecks.clear(); }
  }, [pdfFileCheck, textChecks]);
  const setScanning = useCallback(value => {
    if (value) beginPhotoCheck();
    setScanningState(value);
  }, [beginPhotoCheck]);
  const setPublicKey = useCallback(value => {
    const next = typeof value === "function" ? value(publicKeyRef.current) : value;
    if (next === publicKeyRef.current) return;
    publicKeyRef.current = next; setPublicKeyState(next);
    if (pdfFileCheck.hasSource()) return pdfFileCheck.reverify();
    textChecks.clear();
    return collection.verify(next);
  }, [collection, pdfFileCheck, textChecks]);
  useEffect(() => photoCollection.bindResults(snapshot.results), [photoCollection, snapshot.results]);
  useEffect(() => () => { pdfFileCheck.dispose(); photoCollection.clear(); textChecks.dispose(); }, [pdfFileCheck, photoCollection, textChecks]);
  const clear = useCallback(() => {
    pdfFileCheck.clear(); textChecks.clear(); photoCollection.clear(); collection.clear();
    setHasActivity(false);
    setNotice("Check cleared. Camera off."); setScanning(false);
  }, [pdfFileCheck, textChecks, photoCollection, collection, setScanning]);
  const markActivity = useCallback(() => {
    if (collection.getSnapshot().session === snapshot.session) setHasActivity(true);
  }, [collection, snapshot.session]);
  useEffect(() => {
    // Also clear a page restored from the back/forward cache.
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [clear]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    fetch("/api/keys/default", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((keys) => {
        if (cancelled || !keys?.public_key) return;
        setPublicKey((current) => current || keys.public_key);
      })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [setPublicKey]);

  const addSeal = useCallback((text, frame, { replaceImage = false, originalPage = false, documentId, pdfPage = false } = {}) => {
    if (collection.getSnapshot().session !== snapshot.session || captureEpoch.current !== sourceEpoch) return;
    beginPhotoCheck();
    markActivity();
    if (isQRedEntryLink(text)) {
      setNotice("That code opens qred.org. Scan the pale watermark to read the document seal.");
      return;
    }
    if (!decodeSeal(text)) {
      setNotice(`Unverified QR content: ${text}`);
      return;
    }
    setNotice("");
    const captured = photoCollection.capture(text, frame, { replace: replaceImage, originalPage, documentId, pdfPage });
    if (collection.add(text)) return Promise.all([captured, collection.verify(publicKeyRef.current)]);
    return captured;
  }, [photoCollection, collection, snapshot.session, sourceEpoch, markActivity, beginPhotoCheck]);

  return { ...snapshot, publicKey, setPublicKey, notice, setNotice, addSeal, scanImages,
    scanning, setScanning, textChecks, clear, hasActivity, markActivity, pdfFileCheck, pdfCheck, beginPhotoCheck, sourceEpoch,
    replacePhoto: (id, file) => {
      if (collection.getSnapshot().session === snapshot.session && captureEpoch.current === sourceEpoch) {
        beginPhotoCheck(); photoCollection.replacePage(id, file);
      }
    } };
}

export function SealVerification({ verification, onScanMore, onChooseMore, active = true, onActivity, onFinish }) {
  const [openingKey, setOpeningKey] = useState(false);
  const [keyFileStatus, setKeyFileStatus] = useState("");
  const [readingImage, setReadingImage] = useState(false);
  const [pdfState, setPdfState] = useState({ busy: false, status: "" });
  const [imageAttempt, setImageAttempt] = useState(0);
  const keyRead = useRef(0);
  const imageRead = useRef(0);
  const imageScan = useRef(null);
  const pdfControls = useRef(null);
  const fileDetails = useRef(null);
  const issuerKeyDetails = useRef(null);
  const photoProgressRegion = useRef(null);
  const photoProgress = usePhotoScanProgress();
  useEffect(() => {
    // The real file picker scrolls to the input inside the lower disclosure.
    // Bring its status and Cancel back into view once, not on clock ticks.
    if (active && (readingImage || pdfState.busy)) photoProgressRegion.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, readingImage, imageAttempt, pdfState.busy]);
  useEffect(() => { preparePhotoScanner(); }, []);
  useEffect(() => {
    keyRead.current += 1;
    setOpeningKey(false); setKeyFileStatus("");
    if (issuerKeyDetails.current) issuerKeyDetails.current.open = false;
    return () => { keyRead.current += 1; };
  }, [verification.session]);
  useEffect(() => {
    imageRead.current += 1;
    photoProgress.clear();
    setReadingImage(false);
    return () => { imageRead.current += 1; imageScan.current?.abort(); };
  }, [verification.session, verification.sourceEpoch, photoProgress]);
  const { seals, publicKey, setPublicKey, results, notice, setNotice, busy, addSeal } = verification;
  const hasLocalSeals = seals.some(seal => decodeSeal(seal)?.version === "3") || results.some(result => result.version === "3");
  useEffect(() => {
    if (hasLocalSeals && issuerKeyDetails.current) issuerKeyDetails.current.open = true;
  }, [hasLocalSeals]);

  function startFileActivity() {
    verification.markActivity();
    if (fileDetails.current) fileDetails.current.open = true;
    onActivity?.();
  }

  function readSelectedFile(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      input.value = "";
      return pdfControls.current?.openFile(file);
    }
    return readImage(event);
  }

  async function openPublicKeyFile(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const request = ++keyRead.current;
    setOpeningKey(true);
    setKeyFileStatus("Reading key on this device...");
    try {
      const key = await readVerificationKeyFile(file);
      if (request !== keyRead.current) return;
      setPublicKey(key.publicKey);
      setKeyFileStatus(key.derivedFromPrivateKey
        ? "Private key recognized. Using its public key to check collected seals."
        : "Public key opened. New and collected seals are checked with this key.");
    } catch (error) {
      if (request === keyRead.current) setKeyFileStatus(`Key import failed: ${error.message}`);
    } finally {
      if (request === keyRead.current) setOpeningKey(false);
    }
  }

  async function readImage(event) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    verification.beginPhotoCheck();
    startFileActivity();
    input.value = "";
    imageScan.current?.abort();
    const controller = new AbortController();
    imageScan.current = controller;
    const request = ++imageRead.current;
    setImageAttempt(request);
    const progress = photoProgress.begin("opening");
    let canvas;
    setReadingImage(true);
    setNotice("");
    try {
      canvas = document.createElement("canvas");
      let captureDiagnostic = null;
      // The gallery and Downloads share a decoder. Ordinary QR images also
      // use this input and can be smaller than a full-page camera capture.
      const pixels = await readCameraPhotoFile(file, canvas, {
        signal: controller.signal, requireHighResolution: false,
        onDiagnostic: diagnostic => { captureDiagnostic = diagnostic; },
      });
      if (request !== imageRead.current) return;
      if (!pixels) throw new Error("This photo could not be opened at a usable size. Choose another photo.");
      progress.photoReady();
      // A single photographed sheet can contain four adjacent watermark
      // chunks. Recover them all without asking the user to upload the same
      // image four times. Keep the page photo once for later comparison.
      const action = cameraCaptureFeedback(
        await scanPhotoInWorker(pixels, { returnPayload: true, publicKey, signal: controller.signal, onStage: progress.stage }), captureDiagnostic);
      if (request !== imageRead.current) return;
      if (action.status === "found-multiple") action.texts.forEach((seal, index) => addSeal(seal, index === 0 ? canvas : null));
      else if (action.status === "found") addSeal(action.text, canvas);
      else setNotice(action.message || "No readable seal found. Try another photo.");
      // A timeout can retain useful chunks without completing the page.
      // Set this after collection, which clears notices when adding a seal.
      if (action.timedOut && action.message) setNotice(action.message);
    } catch (error) {
      if (request === imageRead.current && error.name !== "AbortError") setNotice(error.message);
    } finally {
      progress.stop();
      if (canvas) canvas.width = canvas.height = 0;
      if (request === imageRead.current) { imageScan.current = null; setReadingImage(false); }
    }
  }

  function cancelImageScan() {
    imageRead.current += 1;
    imageScan.current?.abort();
    imageScan.current = null;
    photoProgress.clear();
    setReadingImage(false);
    setNotice("Photo scan cancelled.");
  }

  return <section className="verification-card" aria-label="Seal verification" id="document-check">
    <div className="verification-actions"><button type="button" onClick={onFinish || verification.clear}>Finish &amp; clear</button></div>
    {(readingImage || pdfState.status) && <div ref={photoProgressRegion}>
      {readingImage && <><PhotoScanProgress progress={photoProgress} />
        <button type="button" onClick={cancelImageScan}>Cancel photo scan</button></>}
      {pdfState.status && <p role="status" aria-live="polite">{pdfState.status}</p>}
      {pdfState.busy && <button type="button" onClick={() => pdfControls.current?.stop()}>Stop reading PDF</button>}
    </div>}
    {notice && notice !== "Check cleared. Camera off." && <p role="status">{notice}</p>}
    <PhotoTextVerification active={active} publicKey={publicKey} results={results} seals={seals} session={verification.session} checks={verification.textChecks}
      pdfCheck={verification.pdfCheck}
      scanPhotos={verification.scanImages?.photos} captureNotice={verification.scanImages?.notice}
      collectionProgress={verification.progress}
      onScanMore={onScanMore} onChooseMore={onChooseMore} addingPage={readingImage}
      scanning={verification.scanning} verifying={busy} onReplacePhoto={verification.replacePhoto} onFinish={onFinish || verification.clear} />
    <details id="issuer-key-options" className="verification-details" ref={issuerKeyDetails}>
      <summary>Optional: issuer public key</summary>
      <p>{hasLocalSeals
        ? "This collection includes a seal made with a private key file. Use the issuer’s public key file to verify it."
        : "If the issuer supplied a public key, open it before scanning or choosing a page."}</p>
      <label htmlFor="issuer-public-key-file">Open issuer public key file</label>
      <input id="issuer-public-key-file" type="file" accept=".txt,text/plain" onChange={openPublicKeyFile} disabled={openingKey} />
      <p role="status">{keyFileStatus}</p>
      <p className="verification-note">Obtain the key from the issuer through a trusted channel. The default demo key is public test data and proves no issuer identity.</p>
    </details>
    <details className="verification-details" ref={fileDetails}><summary>Open an existing PDF or image</summary>
    <p className="verification-note">PDFs, QR images, and camera frames are processed in this browser and are not sent to a server.</p>
    <details>
      <summary>Optional: use airplane mode</summary>
      <p>Load QRed, then enable airplane mode and turn Wi-Fi and Bluetooth off in your device settings to limit network access while you work. Keep this tab open.</p>
      <p>Try your workflow with a non-sensitive file before opening sensitive documents. Some PDF fonts and text-recognition resources may still need an internet connection.</p>
    </details>
    <label htmlFor="qr-image">Choose QR image</label>
    <input id="qr-image" type="file" accept="image/*" onChange={readImage} />
    <input id="qr-scan-file" type="file" aria-label="Browse for a PDF, photo or scan ZIP" hidden onChange={readSelectedFile} />
    <PdfSealInput check={verification.pdfFileCheck} session={verification.session} controlsRef={pdfControls} onActivity={startFileActivity}
      onStateChange={setPdfState} hideStatus />
    </details>
    <details className="verification-details"><summary>Seal details and recovered text</summary>
    <div aria-live="polite">
      {verification.progress && <p className="collection-progress">
        {collectionProgressMessage(verification.progress, verification.pdfCheck?.proof)}</p>}
      {busy && <p role="status">Verifying…</p>}
      {results.map((result, index) => <article key={result.document_id || index} className="verification-result">
        <h3>{result.status === "VALID" ? "Seal authenticated" : result.status}</h3>
        <p>Document: {result.document_id}</p>
        {result.identity && <>
          <p>{result.identity_authenticated ? "Account authenticated through " + authProvider(result.identity.provider)?.label : "Unverified identity claim"}: {result.identity.email}. Name: {result.identity.name} ({result.identity.name_source === result.identity.provider ? authProvider(result.identity.provider)?.label + " profile" : "self-declared"}).</p>
          {result.identity.provider !== "google" && <p>Email reported by {authProvider(result.identity.provider)?.label}; QRed did not separately verify control of that mailbox.</p>}
        </>}
        {result.timestamp && <p>{result.metadata_authenticated ? "Seal time" : "Claimed seal time"} ({result.attestation ? "QRed server clock" : "signer’s clock"}): <time dateTime={result.timestamp}>{result.timestamp}</time></p>}
        {result.key_id && <p>Key ID: {result.key_id}</p>}
        {result.pdf && <p>Page {result.page_number} of {result.page_count}</p>}
        {result.document_root && <p>Document fingerprint: {result.document_root}</p>}
        {result.error_message && <p>{result.error_message}</p>}
        {result.status === "INCOMPLETE" && <p>{result.collected_chunks} of {result.total_chunks} seals collected. Scan the remaining seals.</p>}
        {result.content && <pre>{result.content}</pre>}
      </article>)}
    </div>
    </details>
  </section>;
}

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { decodeSeal, verifyQRedSeals } from "./qredVerifier.js";
import { isLocalSealVersion } from "./signatureProfile.js";
import { isPaperFile, isPaperPdf } from "./mdoc/MdocPaperComparison.jsx";
import { MdocResult } from "./mdoc/MdocResult.jsx";
import { isMdocFile, useMdoc } from "./mdoc/useMdoc.js";
import { HealthCardResult } from "./shc/HealthCardResult.jsx";
import { isHealthCardFile, useHealthCard } from "./shc/useHealthCard.js";
import { isHealthCardScan, isMdocEngagement, isQRedEntryLink, isCredentialText } from "./qr/qrPayload.js";
import { BirthCredential } from "./vc/BirthCredential.jsx";
import { useBirthCredential } from "./vc/useBirthCredential.js";
import { readVerificationKeyFile } from "./signingKeys.js";
import { createVerificationSession, collectionProgressMessage } from "./verifier/verificationSession.js";
import { createPageTextChecks } from "./verifier/pageTextChecks.js";
import { PhotoTextVerification } from "./verifier/PhotoTextVerification.jsx";
import { createScanPhotoCollection } from "./verifier/scanPhotos.js";
import { PdfSealInput } from "./verifier/PdfSealInput.jsx";
import { authProvider } from "./authProviders.js";
import { PhotoScanProgress } from "./qr/PhotoScanProgress.jsx";
import { createPdfFileCheck } from "./verifier/pdfFileCheck.js";
import { useSelectedPhotoScan } from "./verifier/useSelectedPhotoScan.js";

export function useSealVerification() {
  const [collection] = useState(createVerificationSession);
  const [textChecks] = useState(createPageTextChecks);
  const [scanning, setScanningState] = useState(false);
  const snapshot = useSyncExternalStore(collection.subscribe, collection.getSnapshot);
  const [publicKey, setPublicKeyState] = useState("");
  const publicKeyRef = useRef("");
  const keyOrigin = useRef("selected");
  const [defaultChecked, setDefaultChecked] = useState(false);
  const verifyPage = useCallback((seals, key) =>
    verifyQRedSeals(seals, key, undefined, { defaultKey: keyOrigin.current !== "selected", demoKeyOnly: keyOrigin.current === "demo" }), []);
  const [notice, setNotice] = useState("");
  const [hasActivity, setHasActivity] = useState(false);
  const [scanImages, setScanImages] = useState({ photos: [], notice: "" });
  const [photoCollection] = useState(() => createScanPhotoCollection(setScanImages));
  const captureEpoch = useRef(0);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const { credential, checkCredential, clearCredential } = useBirthCredential();
  const { healthCard, clearHealthCard, checkHealthCard } = useHealthCard();
  const [paperCandidate, setPaperCandidate] = useState(null);
  const { mdoc, clearMdoc, checkMdoc, attachPaper } = useMdoc();
  const beginNewDocument = useCallback(({ file, reason } = {}) => {
    setPaperCandidate(isPaperFile(file) ? file : null);
    captureEpoch.current += 1; setSourceEpoch(captureEpoch.current);
    clearHealthCard({ keepParts: reason === "upload" });
    clearCredential(); clearMdoc(); textChecks.clear(); photoCollection.clear(); collection.reset({ retainKey: reason === "trust" });
    setHasActivity(true); setNotice(""); setScanningState(false);
  }, [clearCredential, clearMdoc, clearHealthCard, textChecks, photoCollection, collection]);
  const acceptCredential = useCallback((text, frame) => {
    if (isHealthCardScan(text)) {
      setPaperCandidate(null);
      return checkHealthCard({ codes: text });
    }
    clearHealthCard();
    return checkCredential(text, frame);
  }, [checkHealthCard, clearHealthCard, checkCredential]);
  const [pdfFileCheck] = useState(() => createPdfFileCheck({ getPublicKey: () => publicKeyRef.current, verifyPage, getExternalKey: collection.getExternalKey,
    onBegin: beginNewDocument,
    onCredential: (text, frame) => { void acceptCredential(text, frame); },
    onComplete: ({ seals, results, images }) => {
      clearHealthCard();
      photoCollection.adopt(images); photoCollection.bindResults(results);
      collection.acceptVerified(seals, results);
    },
  }));
  const openHealthCard = useCallback(file => {
    pdfFileCheck.clear();
    beginNewDocument();
    return checkHealthCard({ file });
  }, [pdfFileCheck, beginNewDocument, checkHealthCard]);
  const openMdoc = useCallback((file, paper) => {
    pdfFileCheck.clear();
    beginNewDocument();
    return checkMdoc(file, paper);
  }, [pdfFileCheck, beginNewDocument, checkMdoc]);
  const pdfCheck = useSyncExternalStore(pdfFileCheck.subscribe, pdfFileCheck.getSnapshot);
  const beginPhotoCheck = useCallback(file => {
    setPaperCandidate(isPaperFile(file) ? file : null);
    clearCredential(); clearMdoc(); clearHealthCard({ keepParts: true });
    if (pdfFileCheck.hasSource()) { pdfFileCheck.clear(); textChecks.clear(); }
  }, [pdfFileCheck, textChecks, clearCredential, clearMdoc, clearHealthCard]);
  const setScanning = useCallback(value => {
    if (value) beginPhotoCheck();
    setScanningState(value);
  }, [beginPhotoCheck]);
  const setPublicKey = useCallback((value, source = "selected") => {
    const next = typeof value === "function" ? value(publicKeyRef.current) : value;
    if (next === publicKeyRef.current && keyOrigin.current === source && !collection.getExternalKey()) return;
    collection.forgetExternalKey();
    keyOrigin.current = source;
    publicKeyRef.current = next; setPublicKeyState(next);
    if (pdfFileCheck.hasSource()) return pdfFileCheck.reverify();
    textChecks.clear();
    return collection.verify(next, verifyPage);
  }, [collection, pdfFileCheck, textChecks, verifyPage]);
  useEffect(() => photoCollection.bindResults(snapshot.results), [photoCollection, snapshot.results]);
  useEffect(() => () => { pdfFileCheck.dispose(); photoCollection.clear(); textChecks.dispose(); }, [pdfFileCheck, photoCollection, textChecks]);
  const clear = useCallback(() => {
    clearCredential(); clearMdoc(); clearHealthCard(); pdfFileCheck.clear(); textChecks.clear(); photoCollection.clear(); collection.clear();
    setPaperCandidate(null); setHasActivity(false);
    setNotice("Check cleared. Camera off."); setScanning(false);
  }, [pdfFileCheck, textChecks, photoCollection, collection, setScanning, clearCredential, clearMdoc, clearHealthCard]);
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
        if (cancelled || controller.signal.aborted || publicKeyRef.current || !keys?.public_key) return;
        return setPublicKey(keys.public_key, keys.source === "worker-environment" ? "configured" : "demo");
      })
      .catch(() => {})
      .finally(() => { clearTimeout(timer); if (!cancelled) setDefaultChecked(true); });
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [setPublicKey]);

  const addSeal = useCallback((text, frame, { replaceImage = false, originalPage = false, documentId, pdfPage = false } = {}) => {
    if (collection.getSnapshot().session !== snapshot.session || captureEpoch.current !== sourceEpoch) return;
    markActivity();
    const health = isHealthCardScan(text);
    const isCredential = health || isCredentialText(text);
    if (isCredential && collection.getSnapshot().seals.length) {
      setPaperCandidate(null);
      setNotice(`A ${health ? "SMART Health Card" : "W3C credential"} cannot be added to a QRed check. Finish and clear this check, then scan the credential again.`);
      return;
    }
    beginPhotoCheck();
    if (isCredential) {
      setNotice("");
      return acceptCredential(text, frame);
    }
    clearHealthCard();
    if (isMdocEngagement(text)) {
      setNotice("This QR code starts a nearby wallet connection. Use a compatible proximity reader, or choose File to check a saved mdoc.");
      return;
    }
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
    if (collection.add(text)) return Promise.all([captured, collection.verify(publicKeyRef.current, verifyPage)]);
    return captured;
  }, [photoCollection, collection, snapshot.session, sourceEpoch, markActivity, beginPhotoCheck, acceptCredential, clearHealthCard, verifyPage]);

  return { ...snapshot, publicKey, setPublicKey, notice, setNotice, addSeal, scanImages, credential, healthCard, openHealthCard, mdoc, openMdoc, attachPaper, paperCandidate,
    selectedKey: publicKey && keyOrigin.current === "selected",
    onExternalKeys: defaultChecked ? (keys, plan, signal) => collection.useExternalKey(snapshot.results, keys, plan, signal, pdfFileCheck) : undefined,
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
  const [pdfState, setPdfState] = useState({ busy: false, status: "" });
  const keyRead = useRef(0);
  const pdfControls = useRef(null);
  const fileDetails = useRef(null);
  const issuerKeyDetails = useRef(null);
  const photoProgressRegion = useRef(null);
  const { seals, publicKey, setPublicKey, results, notice, setNotice, busy, addSeal, credential, healthCard, mdoc } = verification;
  const showingCredential = Boolean(credential || mdoc || healthCard);
  const photoScan = useSelectedPhotoScan({
    session: verification.session, sourceEpoch: verification.sourceEpoch,
    publicKey, addSeal, setNotice,
  });
  useEffect(() => {
    // The real file picker scrolls to the input inside the lower disclosure.
    // Bring its status and Cancel back into view once, not on clock ticks.
    if (active && (photoScan.busy || pdfState.busy)) photoProgressRegion.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, photoScan.busy, photoScan.attempt, pdfState.busy]);
  useEffect(() => {
    keyRead.current += 1;
    setOpeningKey(false); setKeyFileStatus("");
    if (issuerKeyDetails.current) issuerKeyDetails.current.open = false;
    return () => { keyRead.current += 1; };
  }, [verification.session, credential?.id, showingCredential]);
  useEffect(() => {
    if ((credential?.state === "signed" || mdoc || healthCard) && fileDetails.current) fileDetails.current.open = false;
  }, [credential, mdoc, healthCard]);
  const hasLocalSeals = seals.some(seal => isLocalSealVersion(decodeSeal(seal)?.version)) ||
    results.some(result => isLocalSealVersion(result.version));
  useEffect(() => {
    if (hasLocalSeals && issuerKeyDetails.current) issuerKeyDetails.current.open = true;
  }, [hasLocalSeals]);

  function startFileActivity() {
    verification.markActivity();
    if (fileDetails.current) fileDetails.current.open = true;
    onActivity?.();
  }

  function readPairedFiles(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = "";
    if (!files.length) return;
    const saved = files.find(isMdocFile), paper = files.find(isPaperFile);
    if (files.length !== 2 || !saved || !paper || saved === paper) {
      setNotice("Choose one mdoc together with one page photo or PDF.");
      return;
    }
    startFileActivity();
    return verification.openMdoc(saved, paper);
  }

  function readSelectedFile(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (isHealthCardFile(file)) {
      input.value = "";
      startFileActivity();
      return verification.openHealthCard(file);
    }
    if (isMdocFile(file)) {
      input.value = "";
      startFileActivity();
      return verification.openMdoc(file);
    }
    if (isPaperPdf(file)) {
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
    verification.beginPhotoCheck(file);
    startFileActivity();
    input.value = "";
    return photoScan.open(file);
  }

  return <section className="verification-card" aria-label="Seal verification" id="document-check">
    <div className="verification-actions"><button type="button" onClick={onFinish || verification.clear}>Finish &amp; clear</button></div>
    {(photoScan.busy || pdfState.status) && <div ref={photoProgressRegion}>
      {photoScan.busy && <><PhotoScanProgress progress={photoScan.progress} />
        <button type="button" onClick={photoScan.cancel}>Cancel photo scan</button></>}
      {pdfState.status && <p role="status" aria-live="polite">{pdfState.status}</p>}
      {pdfState.busy && <button type="button" onClick={() => pdfControls.current?.stop()}>Stop reading PDF</button>}
    </div>}
    {notice && notice !== "Check cleared. Camera off." && <p role="status">{notice}</p>}
    {healthCard ? <HealthCardResult key={verification.sourceEpoch} check={healthCard} active={active} onScanMore={onScanMore} onChooseMore={onChooseMore}
      busy={photoScan.busy || pdfState.busy} /> :
    mdoc ? <MdocResult key={verification.sourceEpoch} check={mdoc} active={active} onPaper={verification.attachPaper} onFinish={onFinish || verification.clear} /> : credential ? <BirthCredential key={credential.id} active={active} credential={credential} onFinish={onFinish || verification.clear} /> :
    <PhotoTextVerification active={active} publicKey={publicKey} results={results} seals={seals} session={verification.session} checks={verification.textChecks}
      pdfCheck={verification.pdfCheck} onExternalKeys={!openingKey && !photoScan.busy && verification.onExternalKeys}
      scanPhotos={verification.scanImages?.photos} captureNotice={verification.scanImages?.notice}
      collectionProgress={verification.progress}
      onScanMore={onScanMore} onChooseMore={onChooseMore} addingPage={photoScan.busy}
      scanning={verification.scanning} verifying={busy} onReplacePhoto={verification.replacePhoto} onFinish={onFinish || verification.clear} />}
    {verification.paperCandidate && !showingCredential && !seals.length && <label className="verification-details">Compare this paper with an mdoc
      <input type="file" accept=".mdoc,.cbor,application/cbor" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = "";
        if (file) verification.openMdoc(file, verification.paperCandidate);
      }} />
    </label>}
    {!showingCredential && <details id="issuer-key-options" className="verification-details" ref={issuerKeyDetails}>
      <summary>Optional: issuer public key</summary>
      <p>{hasLocalSeals
        ? "This collection includes a seal made with a private key file. Use the issuer’s public key file to verify it."
        : "If the issuer supplied a public key, you can open it here."}</p>
      <label htmlFor="issuer-public-key-file">Open issuer public key file</label>
      <input id="issuer-public-key-file" type="file" accept=".txt,text/plain" onChange={openPublicKeyFile} disabled={openingKey} />
      <p role="status">{keyFileStatus || (verification.selectedKey && "Using the public key selected in this tab.")}</p>
      <p className="verification-note">Obtain the key from the issuer through a trusted channel. The default demo key is public test data and proves no issuer identity.</p>
    </details>}
    <details className="verification-details" ref={fileDetails}><summary>Open a document file</summary>
    <p className="verification-note">Choose a PDF, photo, scan ZIP, SMART Health Card (.smart-health-card), or ISO mdoc (.mdoc or .cbor). To compare paper with an mdoc, you can choose both files together. Files stay in this browser.</p>
    <details>
      <summary>Optional: use airplane mode</summary>
      <p>Load QRed, then enable airplane mode and turn Wi-Fi and Bluetooth off in your device settings to limit network access while you work. Keep this tab open.</p>
      <p>Try your workflow with a non-sensitive file before opening sensitive documents. Some PDF fonts and text-recognition resources may still need an internet connection.</p>
    </details>
    <label htmlFor="qr-image">Choose QR image</label>
    <input id="qr-image" type="file" accept="image/*" onChange={readImage} />
    <input id="qr-scan-file" type="file" aria-label="Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc" hidden onChange={readSelectedFile} />
    <label htmlFor="mdoc-paper-files">Open an mdoc and paper together</label>
    <input id="mdoc-paper-files" type="file" multiple accept=".mdoc,.cbor,.pdf,application/cbor,application/pdf,image/jpeg,image/png,image/webp"
      onChange={readPairedFiles} />
    <PdfSealInput check={verification.pdfFileCheck} session={verification.session} controlsRef={pdfControls} onActivity={startFileActivity}
      onStateChange={setPdfState} hideStatus />
    </details>
    {!showingCredential && <details className="verification-details"><summary>Seal details and recovered text</summary>
    <div aria-live="polite">
      {verification.progress && <p className="collection-progress">
        {collectionProgressMessage(verification.progress, verification.pdfCheck?.proof)}</p>}
      {busy && <p role="status">Verifying…</p>}
      {results.map((result, index) => <article key={result.document_id || index} className="verification-result">
        <h3>{result.status === "VALID" ? "Seal authenticated" : result.status}</h3>
        <p>Document: {result.document_id}</p>
        {result.identity && <>
          {result.account_issuer && <p>Account attestation signed by {result.account_issuer.organization} ({result.account_issuer.domain}).</p>}
          <p>{result.identity_authenticated ? "Account authenticated through " + authProvider(result.identity.provider)?.label : "Unverified identity claim"}: {result.identity.email}. Name: {result.identity.name} ({result.identity.name_source === result.identity.provider ? authProvider(result.identity.provider)?.label + " profile" : "self-declared"}).</p>
          {result.identity.provider !== "google" && <p>Email reported by {authProvider(result.identity.provider)?.label}; QRed did not separately verify control of that mailbox.</p>}
        </>}
        {result.timestamp && <p>{result.metadata_authenticated ? (result.attestation ? "Seal time (attestation server clock)" : "Seal time (signer’s clock)") : "Claimed seal time"}: <time dateTime={result.timestamp}>{result.timestamp}</time></p>}
        {result.key_id && <p>Key ID: {result.key_id}</p>}
        {result.algorithm && <p>Signature algorithm: {result.algorithm}</p>}
        {result.pdf && <p>Page {result.page_number} of {result.page_count}</p>}
        {result.document_root && <p>Document fingerprint: {result.document_root}</p>}
        {result.error_message && <p>{result.error_message}</p>}
        {result.status === "INCOMPLETE" && <p>{result.collected_chunks} of {result.total_chunks} seals collected. Scan the remaining seals.</p>}
        {result.content && <pre>{result.content}</pre>}
      </article>)}
    </div>
    </details>}
  </section>;
}

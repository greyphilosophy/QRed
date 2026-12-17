import { restricted, verificationOnly } from "./restricted/profile.js";
import { useEffect, useRef, useState } from "react";
import { decodeSeal } from "./qredVerifier.js";
import { isLocalSealVersion } from "./signatureProfile.js";
import { MdocResult } from "./mdoc/MdocResult.jsx";
import { isMdocFile, isPaperFile, isPaperPdf, isHealthCardFile } from "./verifier/fileTypes.js";
import { HealthCardResult } from "./shc/HealthCardResult.jsx";
import { CredentialBatch } from "./verifier/CredentialBatch.jsx";
import { BirthCredential } from "./vc/BirthCredential.jsx";
import { readVerificationKeyFile } from "./signingKeys.js";
import { collectionProgressMessage } from "./verifier/verificationSession.js";
import { PhotoTextVerification } from "./verifier/PhotoTextVerification.jsx";
import { PdfSealInput } from "./verifier/PdfSealInput.jsx";
import { authProvider } from "./authProviders.js";
import { PhotoScanProgress } from "./qr/PhotoScanProgress.jsx";
import { useSelectedPhotoScan } from "./verifier/useSelectedPhotoScan.js";

export { useSealVerification } from "./verifier/useSealVerification.js";

export function SealVerification({ verification, onScanMore, onChooseMore, active = true, onActivity, onFinish }) {
  const [openingKey, setOpeningKey] = useState(false);
  const [keyFileStatus, setKeyFileStatus] = useState("");
  const pdfState = verification.pdfCheck;
  const keyRead = useRef(0);
  const fileDetails = useRef(null);
  const issuerKeyDetails = useRef(null);
  const photoProgressRegion = useRef(null);
  const { seals, publicKey, setPublicKey, results, notice, setNotice, busy, addSeal, credential, healthCard, mdoc } = verification;
  const { batch } = verification;
  const showingCredential = Boolean(batch || credential || mdoc || healthCard);
  const photoScan = useSelectedPhotoScan({
    session: verification.session, sourceEpoch: verification.sourceEpoch,
    publicKey, addSeal, setNotice, onCredentials: verification.openPhotoCredentials,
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
    if ((batch || credential?.state === "signed" || credential?.state === "no-credential" || mdoc || healthCard) && fileDetails.current) fileDetails.current.open = false;
  }, [batch, credential, mdoc, healthCard]);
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
      startFileActivity();
      return verification.pdfFileCheck.openFile(file);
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
      {pdfState.busy && <button type="button" onClick={() => verification.pdfFileCheck.cancel()}>Stop reading PDF</button>}
    </div>}
    {notice && notice !== "Check cleared. Camera off." && <p role="status">{notice}</p>}
    {batch ? <CredentialBatch key={batch.id} batch={batch} active={active} onFinish={onFinish || verification.clear} /> :
      healthCard ? <HealthCardResult key={verification.sourceEpoch} check={healthCard} active={active} onScanMore={onScanMore} onChooseMore={onChooseMore}
      busy={photoScan.busy || pdfState.busy} /> :
    mdoc ? <MdocResult key={verification.sourceEpoch} check={mdoc} onConnect={verification.connectNearby} active={active} onPaper={verification.attachPaper} onFinish={onFinish || verification.clear} /> : credential ? <BirthCredential key={credential.id} active={active} credential={credential} onFinish={onFinish || verification.clear} /> :
    <PhotoTextVerification active={active} publicKey={publicKey} results={results} seals={seals} session={verification.session} checks={verification.textChecks}
      pdfCheck={verification.pdfCheck} onKeyRemoved={verification.onKeyRemoved} onExternalKeys={!openingKey && !photoScan.busy && verification.onExternalKeys}
      scanPhotos={verification.scanImages?.photos} captureNotice={verification.scanImages?.notice}
      collectionProgress={verification.progress}
      onScanMore={onScanMore} onChooseMore={onChooseMore} addingPage={photoScan.busy}
      scanning={verification.scanning} verifying={busy} onReplacePhoto={verification.replacePhoto} onFinish={onFinish || verification.clear} />}
    {!restricted && verification.paperCandidate && !showingCredential && !seals.length && <label className="verification-details">Compare this paper with an mdoc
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
      {verificationOnly && <p>Choose only the issuer’s Ed25519 public key. An unlabeled private seed can look like a public key.</p>}
      <label htmlFor="issuer-public-key-file">Open issuer public key file</label>
      <input id="issuer-public-key-file" type="file" accept=".txt,.pem,.bin,.key,.pk,.pub,.falcon,text/plain" onChange={openPublicKeyFile} disabled={openingKey} />
      <p role="status">{keyFileStatus || (verification.selectedKey && "Using the public key selected in this tab.")}</p>
      <p className="verification-note">Obtain the key from the issuer through a trusted channel.{!restricted && " The default demo key is public test data and proves no issuer identity."}</p>
    </details>}
    <details className="verification-details" ref={fileDetails}><summary>Open a document file</summary>
    <p className="verification-note">{restricted ? "Choose a PDF, photo or scan ZIP with local or account Ed25519 QRed seals." : "Choose a PDF, photo, scan ZIP, SMART Health Card (.smart-health-card), or ISO mdoc (.mdoc or .cbor). To compare paper with an mdoc, you can choose both files together."} Files stay in this browser.</p>
    <details>
      <summary>Optional: use airplane mode</summary>
      <p>Load QRed, then enable airplane mode and turn Wi-Fi and Bluetooth off in your device settings to limit network access while you work. Keep this tab open.</p>
      <p>Try your workflow with a non-sensitive file before opening sensitive documents. Some PDF fonts and text-recognition resources may still need an internet connection.</p>
    </details>
    <label htmlFor="qr-image">Choose QR image</label>
    <input id="qr-image" type="file" accept="image/*" onChange={readImage} />
    <input id="qr-scan-file" type="file" aria-label={restricted ? "Browse for a PDF, photo or scan ZIP" : "Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"} hidden onChange={readSelectedFile} />
    {!restricted && <><label htmlFor="mdoc-paper-files">Open an mdoc and paper together</label>
    <input id="mdoc-paper-files" type="file" multiple accept=".mdoc,.cbor,.pdf,application/cbor,application/pdf,image/jpeg,image/png,image/webp"
      onChange={readPairedFiles} /></>}
    <PdfSealInput check={verification.pdfFileCheck} session={verification.session} onActivity={startFileActivity} hideStatus />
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
        {result.wallet_address && <p>Ethereum signing address · <code dir="ltr">{result.wallet_address}</code> · Chain ID {result.chain_id}. Confirm the owner independently.</p>}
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

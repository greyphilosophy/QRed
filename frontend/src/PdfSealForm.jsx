/* eslint-disable no-unused-vars */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { sealPdfInBrowser } from "./pdfClientSeal.js";
import { DEFAULT_PAGE_LAYOUT } from "./pdf/pageScaling.js";
import { manualPlacement } from "./pdf/pageLayouts.js";
import { completeSealedPdfDownload } from "./pdf/sealingCompletion.js";
import { createSealingAttempt } from "./pdf/sealingAttempt.js";
import { PdfToolsLoadError } from "./pdf/loadPdfTools.js";
import { usePreparedAccountSeal } from "./pdf/usePreparedAccountSeal.js";
import { normalizeSigningKey } from "./signingKeys.js";
import { localSigningOnly } from "./signingPolicy.js";
import { WalletSigning } from "./WalletSigning.jsx";
import { GenerateKey } from "./GenerateKey.jsx";
import { mlDsaRestriction } from "./mlDsa.js";
import { ED25519, ECDSA_P256, requiresSeparateKey, FALCON_MRM_1024, FALCON_MRM_512, mrmProfile, localSealVersion, ML_DSA_44, ML_DSA_65 } from "./signatureProfile.js";
import { planNativeLookup, supportedDidMethods } from "./external/providers.js";
import { useSigningKeys } from "./useSigningKeys.js";
import { checkAccountSignInStatus, attestPagesWithAccount } from "./accountSealing.js";
import { AUTH_PROVIDERS, authProvider } from "./authProviders.js";
import { QRedMark } from "./AppIcon.jsx";
import { ProviderMark } from "./ProviderMark.jsx";
import { ACCOUNT_SESSION_SECONDS } from "./accountAuthLimits.js";
import { SealLayoutPicker } from "./SealLayoutPicker.jsx";
import { SealPageEditor } from "./SealPageEditor.jsx";
import { PdfSealProgress } from "./PdfSealProgress.jsx";
import "./pdfSealForm.css";

const BOOTSTRAP_URL = "https://qred.org/";

function fileSizeLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function PageLayoutDraft({ pageLayouts, problems, offline, onApply, ...props }) {
  const [draft, setDraft] = useState(pageLayouts);
  return <SealPageEditor {...props} choices={draft} onChange={setDraft}
    problems={problems} retrying={problems.length > 0} retryLabel={offline ? "Retry" : "Prepare sign-in again"}
    onDone={() => onApply(draft)} />;
}

function IdentifierHelp({ plan, algorithm, invalid }) {
  if (plan?.accountId) return <>
    Use a dedicated QRed key. Paste the .pub file’s contents into {plan.provider} as an SSH key for signing only.
    Anyone can read your username in the seal. Older QRed versions cannot read this seal.
  </>;
  const options = algorithm === ED25519
    ? `github:username, gitlab:username, or a ${supportedDidMethods} identifier`
    : `a ${supportedDidMethods} identifier`;
  if (invalid) return <span className="seal-status-error">
    {algorithm !== ED25519 && "GitHub and GitLab require Ed25519. "}
    Enter {options} (up to 256 characters) or leave this blank.
  </span>;
  return <>Enter {options} so readers can choose to look up your public key.
    Anyone can read the identifier in the seal. Sealing stays offline.</>;
}

export function PdfSealForm({ onUsePublicKey, onOpenAbout, onBusyChange, active = true }) {
  const [file, setFile] = useState(null);
  const keys = useSigningKeys(onUsePublicKey);
  const lookupAlgorithm = keys.algorithm ?? keys.newAlgorithm;
  const issuerDid = requiresSeparateKey(lookupAlgorithm) ? "" : keys.issuerDid;
  const { setIssuerDid } = keys;
  const lookupPlan = planNativeLookup(issuerDid, lookupAlgorithm);
  const invalidIdentifier = issuerDid !== "" && !lookupPlan;
  const [message, setMessage] = useState("");
  const [pageScalingStrategy, setPageScalingStrategy] = useState(DEFAULT_PAGE_LAYOUT);
  const [pageLayouts, setPageLayouts] = useState({});
  const [editorProblems, setEditorProblems] = useState(null);
  const editing = editorProblems !== null;
  const customCount = Object.keys(pageLayouts).length;
  const preparationCache = useMemo(() => ({}), [file]);
  const [attempt] = useState(createSealingAttempt);
  const phase = useSyncExternalStore(attempt.subscribe, attempt.getSnapshot, attempt.getSnapshot);
  const loading = phase !== "idle";
  const authenticating = phase === "authenticating";
  const cancelling = phase === "cancelling";
  const [progress, setProgress] = useState(null);
  const [method, setMethod] = useState(localSigningOnly ? "private-key" : null);
  const walletMode = method === "wallet";
  const withoutLogin = walletMode || method === "private-key";
  const version = walletMode ? "B" : method === "private-key" ? localSealVersion(keys.algorithm ?? ED25519) : "4";
  const { reason: manualLimit, conflicts } = manualPlacement(version, pageLayouts);
  const [checkingAccount, setCheckingAccount] = useState(false);
  const [signingIdentity, setSigningIdentity] = useState(null);
  const provider = authProvider(attempt.current?.provider ?? method);
  const usesAccount = Boolean(provider);
  const pdfInput = useRef(null);
  const editButton = useRef(null);
  const wasEditing = useRef(false);
  const clearSigningIdentity = useCallback(() => setSigningIdentity(null), []);
  const openEditor = useCallback(problems => {
    setEditorProblems(problems);
    setSigningIdentity(null);
    setMessage("");
  }, []);
  const accountPreparation = usePreparedAccountSeal({
    active: active && !editing, file, pageScalingStrategy, pageLayouts, preparationCache,
    offline: withoutLogin, attempt, bootstrapUrl: BOOTSTRAP_URL,
    onStart: clearSigningIdentity, onPageProblems: openEditor,
  });

  useEffect(() => () => attempt.dispose(), [attempt]);

  useLayoutEffect(() => {
    onBusyChange?.(loading);
    return () => onBusyChange?.(false);
  }, [loading, onBusyChange]);

  useLayoutEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function selectFile(next) {
    setFile(next);
    setPageLayouts({});
    setEditorProblems(null);
    setSigningIdentity(null);
    accountPreparation.resume();
    setMessage("");
  }

  function applyLayouts(choices) {
    setPageLayouts(choices);
    setEditorProblems(null);
    accountPreparation.resume();
    if (!editorProblems.length) return;
    if (method === "private-key") void sealPdf(choices);
    else if (walletMode) setMessage("Reconnect your wallet to seal with the updated page layouts.");
    else setMessage("Choose a sign-in provider when the updated PDF is ready.");
  }

  async function runSealingAttempt(request, run) {
    const { signal } = request.controller;
    const onProgress = update => {
      if (attempt.isActive(request)) setProgress(update);
    };
    try {
      const result = await run({ signal, onProgress });
      if (attempt.isActive(request)) setMessage(completeSealedPdfDownload(file.name, result));
    } catch (error) {
      if (!attempt.isActive(request)) return;
      if (error.pageProblems?.length) openEditor(error.pageProblems);
      else setMessage("PDF sealing failed: " + error.message);
    } finally {
      if (attempt.isCurrent(request)) {
        if (signal.aborted) setMessage("Sealing cancelled.");
        if (request.session) {
          setCheckingAccount(false);
          accountPreparation.pause();
        }
        setProgress(null);
        attempt.settle(request);
      }
    }
  }

  function openKeyFile(event) {
    const input = event.currentTarget;
    const selectedFile = input.files?.[0];
    input.value = ""; // Allow choosing the same file again after an error/cancel.
    if (!selectedFile) return;
    void keys.openFile(selectedFile);
  }

  function cancelSealing() {
    if (!attempt.cancel()) return;
    setCheckingAccount(false);
    setMessage("");
  }

  async function checkSignInStatus() {
    const request = attempt.current;
    if (!request?.session || !attempt.isActive(request, "authenticating")) return;
    setCheckingAccount(true);
    try {
      const result = await checkAccountSignInStatus(request.provider, request.session,
        { signal: request.controller.signal });
      if (!attempt.isActive(request, "authenticating")) return;
      if (result.status === "ready") setMessage("Account sign-in verified. Finishing PDF sealing locally…");
      else if (result.status === "failed") setMessage("Account sign-in failed: " +
        (result.error || "The provider could not complete sign-in."));
      else setMessage("Sign-in is not complete yet. Return here after using the provider's login window.");
    } catch (error) {
      if (attempt.isActive(request, "authenticating")) {
        setMessage("Could not check sign-in status: " + error.message);
      }
    } finally {
      if (attempt.isCurrent(request)) setCheckingAccount(false);
    }
  }

  function startPreparedProvider(event, id) {
    const prepared = accountPreparation.getPrepared();
    const session = prepared?.sessions?.[id];
    if (!prepared || !session || prepared.file !== file || prepared.pageLayouts !== pageLayouts ||
        prepared.pageScalingStrategy !== pageScalingStrategy || attempt.current ||
        Date.now() >= session.startedAt + ACCOUNT_SESSION_SECONDS * 1000 - 10000) {
      event.preventDefault();
      if (!attempt.current) {
        setMessage("Sign-in preparation expired. Preparing a fresh authorization…");
        accountPreparation.retry();
      }
      return;
    }
    const request = attempt.reserve({ provider: id, session });
    if (!request) { event.preventDefault(); return; }
    setTimeout(() => {
      if (!attempt.isActive(request)) return;
      setMethod(id);
      setProgress(null);
      setMessage("Complete " + authProvider(id).label + " sign-in. Your PDF remains open in QRed.");
      attempt.transition(request, "authenticating");
      void runSealingAttempt(request, progress => attestPagesWithAccount(id, prepared.prepared.pages, {
        popup: null, preparedSession: session, signal: progress.signal,
        onIdentity: identity => {
          if (attempt.isActive(request)) setSigningIdentity(identity);
        },
        onStatus: status => {
          if (attempt.isActive(request, "authenticating")) setMessage(status);
        },
        complete: async (receipts, { finalizePdf }) => {
          if (!attempt.transition(request, "sealing")) throw new Error("Sealing cancelled");
          setCheckingAccount(false);
          setMessage("");
          setProgress({ stage: "signing" });
          return prepared.prepared.finish(receipts, { ...progress, signFinalPdf: finalizePdf });
        },
      }));
    }, 0);
  }

  async function sealPdf(choices = pageLayouts, wallet) {
    if (!file || !method || (method === "private-key" && !keys.privateKey.trim())) {
      setMessage("Choose a PDF and a sealing method. For local sealing, generate, open, or paste your private key.");
      return;
    }
    if (usesAccount) {
      setMessage("Choose one of the prepared sign-in links.");
      return;
    }
    if (walletMode ? !wallet : invalidIdentifier) return;
    const request = attempt.reserve();
    if (!request) return;
    setProgress({ stage: "preparing" });
    setMessage("");
    setSigningIdentity(null);
    attempt.transition(request, "sealing");
    return runSealingAttempt(request, progress => sealPdfInBrowser({
      file, bootstrapUrl: BOOTSTRAP_URL,
      ...(walletMode ? { wallet } : { privateKey: normalizeSigningKey(keys.privateKey, "private"),
        publicKey: keys.publicKey || undefined, issuerDid: issuerDid || undefined }),
      encodingStrategy: "automatic", pageScalingStrategy, pageLayouts: choices, preparationCache, ...progress,
    }));
  }

  const documentHeader = (
    <>
      <h2 className="seal-form-heading"><QRedMark />Seal PDF</h2>
      {(loading || accountPreparation.preparing) && <PdfSealProgress
        progress={loading ? progress : accountPreparation.progress} preparing={!loading}
        active={active} authenticating={authenticating} providerLabel={provider?.label}
        message={message} cancelling={cancelling} onCancel={cancelSealing}
        onCheckSignIn={checkSignInStatus} checkingAccount={checkingAccount} />}
      {message && !loading && <p id="stamp-result" role="status" className={`seal-status${message.includes("failed") ? " seal-status-error" : ""}`}>
        {message}
      </p>}
      <input ref={pdfInput} id="pdf-to-stamp" className="seal-file-input" aria-label="Open PDF"
        type="file" accept="application/pdf" disabled={loading}
        onChange={event => selectFile(event.target.files?.[0] || null)} />
      {file ? <div className="seal-file-card">
        <svg viewBox="0 0 24 28" width="27" height="31" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M5 1h9l6 6v19H5zM14 1v6h6M8 12h9M8 16h9M8 20h6" />
        </svg>
        <div className="seal-file-description">
          <span className="seal-file-name">{file.name}</span>
          <span className="seal-file-meta">PDF · {fileSizeLabel(file.size)}</span>
        </div>
        <button type="button" className="seal-icon-action" aria-label="Remove PDF" disabled={loading}
          onClick={() => {
            selectFile(null);
            if (pdfInput.current) pdfInput.current.value = "";
          }}><span aria-hidden="true">×</span></button>
      </div> : <div className="seal-file-picker">
        <span className="seal-file-placeholder" aria-hidden="true">▣</span>
        <button type="button" className="seal-primary-action" disabled={loading} onClick={() => pdfInput.current?.click()}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M3 7V5h6l2 2h10v3M3 10h19l-3 10H3z" />
          </svg>
          Choose PDF
        </button>
      </div>}
      <p className="seal-privacy-line">Your PDF stays on this device.</p>
      {!file && !method && !mlDsaRestriction && <p className="seal-key-help">Choose Sign with wallet or a private key before opening a PDF to skip account sign-in preparation.</p>}
    </>
  );

  if (editing) return <div className="pdf-seal-form">
    {documentHeader}
    <PageLayoutDraft file={file} defaultLayout={pageScalingStrategy} version={version}
      pageLayouts={pageLayouts} problems={editorProblems} offline={withoutLogin}
      onApply={applyLayouts} onCancel={() => {
        if (editorProblems.length) setMessage("Sealing stopped. Your previous layouts are unchanged.");
        setEditorProblems(null);
      }} />
  </div>;

  return (
    <div className="pdf-seal-form">
      {documentHeader}
      <SealLayoutPicker value={pageScalingStrategy} onChange={value => {
        setPageScalingStrategy(value);
        accountPreparation.resume();
        setMessage("");
      }} disabled={loading} />
      {file && <div>
        <button ref={editButton} type="button" className="seal-secondary-action" disabled={loading}
          onClick={() => { if (!attempt.current) openEditor([]); }}>Edit page layouts</button>
        {customCount > 0 && <p className="seal-key-help">
          {customCount} {customCount === 1 ? "page has a custom layout" : "pages have custom layouts"}. The layout above applies only to other pages.
        </p>}
      </div>}

      {onOpenAbout ? <button type="button" className="seal-inline-action seal-about-action" onClick={onOpenAbout}>
        How sealing works<span aria-hidden="true">›</span>
      </button> : <details className="seal-help-details">
        <summary>About seals, privacy and page layouts</summary>
        <p>QRed reads the original PDF locally before sealing. It signs embedded text, lettering recognized in images, and each recorded OCR misreading with its line position. The default layout keeps readable watermarks and adds seal sheets when needed. Those sheets contain a backup of the whole signed document. Spare space can carry a small visual reference. Pages without readable text use a visual or blank reference.</p>
        <p>Use Edit page layouts to choose a different seal for individual pages. QRed signs the whole page, including the current values of supported form fields. If any page uses a footer or footer fallback layout, QRed flattens the fields throughout the PDF. Otherwise the fields remain editable.</p>
        <p>Review the saved PDF before sharing. Fine visual details, including digits or faces, may not be preserved in the reference. A printed QR seal alone does not guarantee every visible detail is unchanged.</p>
        <p>For account sealing, QRed receives SHA-256 page and finished-file fingerprints, file length, page counts, and account details, but not your PDF, extracted text, or private key. These commitments are unsalted: QRed's server could recognize repeated pages or files or test guesses about their contents. Your chosen provider receives the login request, not your document fingerprints.</p>
        <p>Account seals include the provider's name, profile name, email, account identifier and signing time, all readable by anyone with the seal. A profile name does not establish legal identity or signing authority. QRed does not independently verify Microsoft or Amazon email ownership. Finished seals can be checked offline.</p>
      </details>}

      <section className="seal-auth-section" aria-label="Sealing identity">
        {loading
          ? <p className="sealing-method-selected">Sealing method: {walletMode ? "Ethereum wallet" : method === "private-key" ? "Private key (offline)" : provider.label + " login"}</p>
          : <fieldset className="sealing-methods">
            <legend>{localSigningOnly ? "Offline signing" : "Choose how to sign"}</legend>
            {localSigningOnly && <p className="seal-auth-copy">Use a local Ed25519 key. Give recipients the public key through a trusted channel. This seal proves key possession and carries no account identity.</p>}
            {!localSigningOnly && <p className="seal-auth-copy">Account sealing sends page and finished-file fingerprints to QRed. Your account name and email are readable in the seals.</p>}
            {!localSigningOnly && !file && <p className="seal-auth-copy">Choose a PDF to enable sign-in. You can select a signing method first.</p>}
            <div className="sealing-method-grid">
              {!localSigningOnly && Object.entries(AUTH_PROVIDERS).map(([id, account]) => {
                const session = accountPreparation.prepared?.sessions?.[id];
                const usable = active && !withoutLogin && file && !loading && !keys.busy && session &&
                  Date.now() < session.startedAt + ACCOUNT_SESSION_SECONDS * 1000 - 10000;
                const label = account.button;
                return usable ? <a key={id} href={session.authorize_url}
                  target="_blank" rel="noopener noreferrer" className="account-provider-choice"
                  aria-label={label} onClick={event => startPreparedProvider(event, id)}>
                  <ProviderMark provider={id} /><span>{label}</span>
                </a> : <button key={id} type="button"
                  disabled={!active || !withoutLogin || loading || keys.busy}
                  onClick={() => {
                    // Explicitly choosing an account method exits offline mode.
                    // No account request is made until this click (and a PDF is
                    // selected). The final OAuth URL must still be prepared
                    // before the user clicks its link in a second gesture.
                    setMethod(null);
                    accountPreparation.resume();
                    setSigningIdentity(null);
                    setMessage(file
                      ? `Preparing ${account.label} sign-in. Tap ${account.label} again when ready.`
                      : "Open a PDF, then choose an account provider.");
                  }}
                  aria-pressed="false" aria-label={label}
                  className="account-provider-choice" aria-busy={Boolean(accountPreparation.preparing && file && !withoutLogin)}>
                  <ProviderMark provider={id} /><span>{label}</span>
                </button>;
              })}
              {!mlDsaRestriction && <button type="button" className="seal-private-choice" aria-pressed={walletMode}
                disabled={!active || loading || keys.busy}
                onClick={() => { setMethod("wallet"); setMessage(""); setSigningIdentity(null); }}>
                Sign with wallet
              </button>}
              <button type="button" className="seal-private-choice" aria-label="Private key (offline)"
                aria-pressed={method === "private-key"}
                onClick={() => { setMethod("private-key"); accountPreparation.resume(); setMessage(""); setSigningIdentity(null); }}
                disabled={loading || keys.busy}>
                <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
                  <circle cx="8" cy="8" r="5" /><path d="m12 12 9 9m-5-5 3-3m-1 5 3-3" />
                </svg>
                Use a private key · offline
              </button>
            </div>
            {file && !withoutLogin && accountPreparation.paused &&
              <button type="button" className="seal-secondary-action" onClick={() => {
                accountPreparation.resume();
                setMessage("");
              }}>Prepare sign-in again</button>}
            {file && !withoutLogin && accountPreparation.error &&
              <p className="seal-status" role="status">
                {accountPreparation.error instanceof PdfToolsLoadError
                  ? <>{accountPreparation.error.message}{" "}
                    <a className="seal-inline-action" href="/#/seal" target="_blank" rel="noopener noreferrer">Open QRed in a new tab</a></>
                  : <>Could not prepare sign-in: {accountPreparation.error.message}{" "}
                    <button type="button" className="seal-inline-action" onClick={accountPreparation.retry}>Retry preparation</button></>}
              </p>}
          </fieldset>}
      </section>
      {usesAccount && signingIdentity && <p className="seal-status" role="status">
        Authenticated as {signingIdentity.email} through {provider.label}.
      </p>}
      {walletMode && <WalletSigning file={file} loading={loading} disabled={!active || conflicts.length > 0}
        onSeal={wallet => sealPdf(pageLayouts, wallet)} />}
      {method === "private-key" && <section className="seal-private-section" aria-labelledby="seal-private-heading">
        <h3 id="seal-private-heading">Seal with a private key</h3>
        <p className="seal-auth-copy">Generate or open a private key to sign without an account. Save it securely—QRed cannot recover it.</p>
        <div className="seal-key-start-actions">
          <label htmlFor="signing-private-key-file">Open private key file</label>
          <input id="signing-private-key-file" type="file" accept=".txt,.pem,.bin,.key,.sk,.falcon,text/plain" onChange={openKeyFile} disabled={keys.busy || loading} />
          <label htmlFor="signing-algorithm">New key algorithm</label>
          <select id="signing-algorithm" disabled={keys.busy || loading} value={keys.newAlgorithm}
            onChange={event => keys.setNewAlgorithm(event.target.value)} aria-describedby="signing-algorithm-help">
            <option value={ED25519}>Ed25519 · Compact</option>
            <option value={ECDSA_P256} disabled={!!mlDsaRestriction}>ECDSA-P256 · Classical</option>
            <optgroup label="Post-quantum" disabled={!!mlDsaRestriction}>
              <option value={ML_DSA_44}>ML-DSA-44 · Smaller signatures</option>
              <option value={ML_DSA_65}>ML-DSA-65 · Higher security</option>
              <option value={FALCON_MRM_512}>FALCON-MRM-512 · Experimental</option>
              <option value={FALCON_MRM_1024}>FALCON-MRM-1024 · Experimental</option>
            </optgroup>
          </select>
          <small className="seal-key-help" id="signing-algorithm-help" aria-live="polite">
            {keys.newAlgorithm === ECDSA_P256 &&
              "P-256 uses SHA-256. Open a dedicated unencrypted PKCS#8 PEM signing key or generate a new pair. "}
            {keys.newAlgorithm === ML_DSA_44 &&
              "With ML-DSA-44, a short record can fit in one QR code. Longer records may need extra codes or seal sheets. "}
            {keys.newAlgorithm === ML_DSA_65 &&
              "ML-DSA-65 needs at least two QR codes and may add seal sheets. "}
            {keys.newAlgorithm === FALCON_MRM_512 && "Smaller seals, with a lower security target than FALCON-MRM-1024. "}
            {(mrmProfile(keys.newAlgorithm) || mrmProfile(keys.algorithm)) &&
              "Experimental message recovery. Use a disposable key and test documents only. This format has no NIST approval. "}
            {keys.algorithm && keys.newAlgorithm !== keys.algorithm &&
              `Your current key still uses ${keys.algorithm}. Generate a new pair to switch algorithms.`}
          </small>
          {active && <GenerateKey key={keys.newAlgorithm} algorithm={keys.newAlgorithm}
            generate={keys.generate} busy={keys.busy} disabled={keys.busy || loading} />}
        </div>
        <label className="seal-key-label" htmlFor="signing-private-key">Private Key</label>
        <input
          id="signing-private-key"
          aria-label="Private Key"
          aria-describedby="private-key-help"
          type={keys.visible ? "text" : "password"}
          value={keys.privateKey}
          onChange={e => keys.setPrivateKey(e.target.value)}
          placeholder="Open, generate, or paste a private key"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={keys.busy || loading}
        />
        <small id="private-key-help" className="seal-key-help">Keep secret. Raw 32-byte Ed25519 seed in Base64 or Base64URL{mlDsaRestriction ? "." : ", or a labeled QRed ECDSA-P256, ML-DSA or FALCON-MRM private key. You can also open a P-256 private key file (.pem). For binary Falcon keys, open a dedicated test key file (.bin, .key, .sk or .falcon)."}</small>
        <div className="seal-key-actions">
          <button type="button" className="seal-secondary-action" onClick={keys.toggleVisibility}>
            {keys.visible ? "Hide private key" : "Show private key"}
          </button>
          <button type="button" className="seal-secondary-action" onClick={() => keys.save("private")} disabled={!keys.privateKey.trim() || keys.busy || loading}>Save private key</button>
        </div>
        <p className="seal-key-help">Save your private key before leaving. The saved file is unencrypted.</p>
        <p className="seal-key-help">Your public key is derived automatically and can be shared for verification.</p>
        <div className="seal-key-actions">
          <button type="button" className="seal-secondary-action" onClick={() => keys.save("public")} disabled={!keys.publicKey.trim() || keys.busy || loading}>Save public key</button>
          {onUsePublicKey && <button type="button" className="seal-secondary-action" onClick={keys.useForVerification} disabled={!keys.publicKey.trim() || keys.busy || loading}>Use public key to verify</button>}
        </div>
        {requiresSeparateKey(lookupAlgorithm)
          ? <p className="seal-key-help">{lookupAlgorithm === ECDSA_P256
            ? "Share a QRed public key or the matching SPKI public key in PEM format separately. P-256 is a classical signature."
            : "Share the public key separately. Recipients need it and an updated QRed to read this experimental seal. Anyone with the key can read the evidence."}</p>
          : <>
            <label className="seal-key-label" htmlFor="signing-issuer-did">Public key identifier (optional)</label>
            <input id="signing-issuer-did" type="text" aria-describedby="issuer-did-help" aria-invalid={invalidIdentifier}
              value={issuerDid} onChange={event => setIssuerDid(event.target.value)}
              placeholder="did:web:issuer.example#key-1" autoComplete="off" autoCapitalize="none"
              spellCheck={false} disabled={keys.busy || loading} />
            <small id="issuer-did-help" className="seal-key-help">
              <IdentifierHelp plan={lookupPlan} algorithm={lookupAlgorithm} invalid={invalidIdentifier} />
            </small>
          </>}
        {keys.algorithm === ED25519 && <div>
          <button type="button" className="seal-inline-action" onClick={keys.saveSshPublicKey}
            disabled={keys.busy || loading}>Save SSH public key</button>
        </div>}
        {keys.status && <p id="signing-key-status" role="status" className={`seal-status${keys.error ? " seal-status-error" : ""}`}>{keys.status}</p>}
        {keys.algorithm && <strong aria-live="polite">Signing with {keys.algorithm}.</strong>}
        {conflicts.length > 0 && <div role="alert" className="seal-status seal-status-error">
          <p>{manualLimit}</p>
          <button type="button" className="seal-inline-action" disabled={loading || keys.busy}
            onClick={() => openEditor([])}>Edit {conflicts.length === 1 ? "page" : "pages"} {conflicts.join(", ")}</button>
        </div>}
        <button type="button" className="seal-primary-action seal-save-action" onClick={() => sealPdf()}
          disabled={loading || keys.busy || invalidIdentifier || conflicts.length > 0} aria-busy={loading}>
          {loading ? "Sealing..." : "Seal and save PDF"}
        </button>
        <details className="seal-help-details">
          <summary>Optional: use airplane mode</summary>
          <p>Load QRed, then enable airplane mode and turn Wi-Fi and Bluetooth off in your device settings to limit network access while you work. Keep this tab open.</p>
          <p>Try your workflow with a non-sensitive file before opening sensitive documents. Some PDF fonts and text-recognition resources may still need an internet connection.</p>
        </details>
      </section>}
    </div>
  );
}

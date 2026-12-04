/* eslint-disable no-unused-vars */
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sealPdfInBrowser, prepareAccountPdfSeal } from "./pdfClientSeal.js";
import { DEFAULT_PAGE_LAYOUT } from "./pdf/pageScaling.js";
import { decodeSigningKey, deriveSigningPublicKey, generateSigningKeyPair, readSigningKeyFile, validateSigningKeyPair } from "./signingKeys.js";
import { encodeBase64Url } from "./sealSignature.js";
import { beginAccountSignIn, finishAccountSignIn, checkAccountSignInStatus, attestPagesWithAccount, accountSealingAvailable } from "./accountSealing.js";
import { AUTH_PROVIDERS, authProvider } from "./authProviders.js";
import { QRedMark } from "./AppIcon.jsx";
import { ProviderMark } from "./ProviderMark.jsx";
import { ACCOUNT_SESSION_SECONDS } from "./accountAuthLimits.js";
import { SealLayoutPicker } from "./SealLayoutPicker.jsx";
import { PdfSealProgress } from "./PdfSealProgress.jsx";
import "./pdfSealForm.css";

const BOOTSTRAP_URL = "https://qred.org/";

function fileSizeLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sealingMessages({ footerPages = [], footerReasons = {}, sheetCount = 0, sheetPages = [], ocrUnavailablePages = [] }) {
  const messages = ocrUnavailablePages.length
    ? [`OCR was unavailable on page(s) ${ocrUnavailablePages.join(", ")}. Their seals use the PDF text or visual reference. Load the English reader and seal again to include image lettering.`]
    : [];
  if (sheetCount) return [...messages, `Appended ${sheetCount} seal sheet${sheetCount === 1 ? "" : "s"} containing the whole document. Scan their large codes in any order, then photograph the ${sheetPages.length} original page${sheetPages.length === 1 ? "" : "s"}.`];
  if (!footerPages.length) return messages;
  return [...messages, `Clear footer added to page(s) ${footerPages.join(", ")} to keep seals readable.`,
    ...footerPages.filter(page => footerReasons[page]).map(page => `Page ${page}: ${footerReasons[page]}`)];
}

function saveText(text, filename) {
  const url = URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Allow browsers to start the download before releasing its URL.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PdfSealForm({ onUsePublicKey, onOpenAbout, onBusyChange, active = true }) {
  const [file, setFile] = useState(null);
  const [privateKey, setPrivateKey] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [message, setMessage] = useState("");
  const [keyStatus, setKeyStatus] = useState("");
  const [keyError, setKeyError] = useState(false);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [pageScalingStrategy, setPageScalingStrategy] = useState(DEFAULT_PAGE_LAYOUT);
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [preparationProgress, setPreparationProgress] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [method, setMethod] = useState(null);
  const [preparedProviders, setPreparedProviders] = useState(null);
  const [preparingProviders, setPreparingProviders] = useState(false);
  const [prepareError, setPrepareError] = useState("");
  const [prepareRetry, setPrepareRetry] = useState(0);
  const [preparationPaused, setPreparationPaused] = useState(false);
  const [authenticating, setAuthenticating] = useState(false);
  const [checkingAccount, setCheckingAccount] = useState(false);
  const [signingIdentity, setSigningIdentity] = useState(null);
  const provider = authProvider(method);
  const usesAccount = Boolean(provider);
  const activeRequest = useRef(null);
  const preparedRef = useRef(null);
  const preparationRef = useRef(null);
  const derivedFor = useRef("");
  const pdfInput = useRef(null);

  // Prepare everything that could stall Android's backgrounded QRed tab
  // before enabling one-tap provider links. No copies of the PDF are stored:
  // the prepared plans and original File remain only in this tab's memory.
  useEffect(() => {
    if (!active || activeRequest.current || preparationPaused || !file || method === "private-key" || !accountSealingAvailable) {
      setPreparedProviders(null);
      setPreparingProviders(false);
      setPreparationProgress(null);
      return;
    }
    let current = true;
    const controller = new AbortController();
    const createdSessions = [];
    let refreshTimer;
    const currentPreparation = { controller, sessions: createdSessions };
    preparationRef.current = currentPreparation;
    preparedRef.current = null;
    setPreparedProviders(null);
    setPreparingProviders(true);
    setPreparationProgress({ stage: "account-setup" });
    setPrepareError("");
    setSigningIdentity(null);
    const work = async () => {
      const response = await fetch("/api/auth/config", {
        signal: controller.signal, credentials: "same-origin",
      });
      if (!response.ok) throw new Error("Could not check account sign-in availability");
      const config = await response.json();
      if (!config || typeof config !== "object") throw new Error("Invalid account sign-in configuration");
      const enabled = Object.keys(AUTH_PROVIDERS).filter(id => config[id] === true);
      if (!enabled.length) throw new Error("No account sign-in providers are enabled");
      const prepared = await prepareAccountPdfSeal({
        file, bootstrapUrl: BOOTSTRAP_URL, encodingStrategy: "automatic", pageScalingStrategy, signal: controller.signal,
        onProgress: update => {
          if (current && !controller.signal.aborted && !activeRequest.current) setPreparationProgress(update);
        },
      });
      if (controller.signal.aborted) return;
      setPreparationProgress({ stage: "authorizing" });
      const results = await Promise.allSettled(enabled.map(async providerId => {
        const session = await beginAccountSignIn(providerId, prepared.pages, {
          signal: controller.signal,
        });
        createdSessions.push(session);
        return [providerId, session];
      }));
      if (!current || controller.signal.aborted) return;
      const sessions = Object.fromEntries(results.filter(result => result.status === "fulfilled")
        .map(result => result.value));
      if (!Object.keys(sessions).length) {
        const failed = results.find(result => result.status === "rejected");
        throw failed?.reason || new Error("Account sign-in preparation failed");
      }
      const value = { file, pageScalingStrategy, prepared, sessions };
      preparedRef.current = value;
      setPreparedProviders(value);
      setPreparingProviders(false);
      setPreparationProgress(null);
      // Refresh the short-lived, document-bound URLs before the user clicks.
      // This does not re-open or copy the PDF; it only renews the session.
      const remaining = Math.min(...Object.values(sessions).map(session =>
        session.startedAt + ACCOUNT_SESSION_SECONDS * 1000 - Date.now() - 20000));
      refreshTimer = setTimeout(() => {
        if (current && !activeRequest.current) setPrepareRetry(value => value + 1);
      }, Math.max(1000, remaining));
    };
    void work().catch(error => {
      if (current && !controller.signal.aborted) {
        setPreparedProviders(null);
        setPreparingProviders(false);
        setPreparationProgress(null);
        setPrepareError("Could not prepare sign-in: " + error.message);
      }
    });
    return () => {
      current = false;
      clearTimeout(refreshTimer);
      controller.abort();
      if (preparationRef.current === currentPreparation) preparationRef.current = null;
      if (preparedRef.current?.file === file) preparedRef.current = null;
      // The chosen session is cleaned by the attestation helper; discard
      // other stateless session cookies when a PDF/layout/method changes.
      for (const session of createdSessions) {
        if (activeRequest.current?.session === session) continue;
        void finishAccountSignIn(session.provider, session);
      }
    };
  }, [active, file, pageScalingStrategy, method === "private-key", prepareRetry, preparationPaused]);

  useEffect(() => () => {
    activeRequest.current?.controller.abort();
    activeRequest.current = null;
  }, []);

  useLayoutEffect(() => {
    onBusyChange?.(loading);
    return () => onBusyChange?.(false);
  }, [loading, onBusyChange]);

  useEffect(() => {
    let current = true;
    if (derivedFor.current === privateKey) return;
    derivedFor.current = "";
    setPublicKey("");
    if (privateKey.trim()) deriveSigningPublicKey(privateKey)
      .then(key => { if (current) { derivedFor.current = privateKey; setPublicKey(key); } }).catch(() => {});
    return () => { current = false; };
  }, [privateKey]);

  // Expose the key only to explicitly enabled test harnesses, while mounted.
  useEffect(() => {
    if (typeof window === "undefined" || window.__qredTestMode !== true) return;
    window.__qredPublicKeys = publicKey;
    return () => { delete window.__qredPublicKeys; };
  }, [publicKey]);

  function reportKeyStatus(text, error = false) {
    setKeyStatus(text);
    setKeyError(error);
  }

  async function generateKeys() {
    if ((privateKey || publicKey) && !window.confirm("Replace the current keys with a new pair? Save your private key first if you want to reuse it.")) return;
    setLoadingKeys(true);
    reportKeyStatus("Generating an Ed25519 key pair in this browser...");
    try {
      const keys = await generateSigningKeyPair();
      derivedFor.current = keys.privateKey;
      setPrivateKey(keys.privateKey);
      setPublicKey(keys.publicKey);
      setShowPrivateKey(false);
      reportKeyStatus("Key pair generated. You can seal a PDF now. Save your private key to reuse this signing identity later.");
    } catch (error) {
      reportKeyStatus(`Key generation failed: ${error.message}`, true);
    } finally {
      setLoadingKeys(false);
    }
  }

  async function openKeyFile(event) {
    const input = event.currentTarget;
    const selectedFile = input.files?.[0];
    input.value = ""; // Allow choosing the same file again after an error/cancel.
    if (!selectedFile) return;
    setLoadingKeys(true);
    reportKeyStatus("Reading key file on this device...");
    try {
      const key = await readSigningKeyFile(selectedFile, "private");
      const matchingPublicKey = await deriveSigningPublicKey(key);
      const currentPrivateKey = privateKey.trim().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      if (currentPrivateKey && currentPrivateKey !== key && !window.confirm("Replace the current signing keys with this private key? Save your current private key first if you want to reuse it.")) {
        reportKeyStatus("Key import cancelled. Current keys kept.");
        return;
      }
      derivedFor.current = key;
      setPrivateKey(key);
      setPublicKey(matchingPublicKey);
      setShowPrivateKey(false);
      reportKeyStatus("Private key opened. Matching public key derived. You can seal a PDF now.");
    } catch (error) {
      reportKeyStatus(`Key import failed: ${error.message}`, true);
    } finally {
      setLoadingKeys(false);
    }
  }

  function saveKey(kind) {
    try {
      const key = encodeBase64Url(decodeSigningKey(kind === "private" ? privateKey : publicKey, kind));
      saveText(key, `qred-ed25519-${kind}-key.txt`);
      reportKeyStatus(kind === "private"
        ? "Private key ready to save to your device. This file is unencrypted: keep it private and store it securely."
        : "Public key ready to save to your device. Share this key with anyone who needs to verify your seals.");
    } catch (error) {
      reportKeyStatus(error.message, true);
    }
  }

  function usePublicKey() {
    try {
      const key = encodeBase64Url(decodeSigningKey(publicKey, "public"));
      onUsePublicKey(key);
      reportKeyStatus("Public key selected for verification on this device. It will be used when you check your seals.");
    } catch (error) {
      reportKeyStatus(error.message, true);
    }
  }

  function cancelSealing() {
    const request = activeRequest.current;
    if (!request || request.controller.signal.aborted) return;
    request.controller.abort();
    setCancelling(true);
    setAuthenticating(false);
    setCheckingAccount(false);
    setMessage("");
  }

  async function checkSignInStatus() {
    const request = activeRequest.current;
    if (!request?.session || request.phase !== "authenticating" || request.controller.signal.aborted) return;
    setCheckingAccount(true);
    try {
      const result = await checkAccountSignInStatus(request.provider, request.session,
        { signal: request.controller.signal });
      if (activeRequest.current !== request || request.phase !== "authenticating" || request.controller.signal.aborted) return;
      if (result.status === "ready") setMessage("Account sign-in verified. Finishing PDF sealing locally…");
      else if (result.status === "failed") setMessage("Account sign-in failed: " +
        (result.error || "The provider could not complete sign-in."));
      else setMessage("Sign-in is not complete yet. Return here after using the provider's login window.");
    } catch (error) {
      if (activeRequest.current === request && request.phase === "authenticating" && !request.controller.signal.aborted) {
        setMessage("Could not check sign-in status: " + error.message);
      }
    } finally {
      if (activeRequest.current === request) setCheckingAccount(false);
    }
  }

  function startPreparedProvider(event, id) {
    const prepared = preparedRef.current;
    const session = prepared?.sessions?.[id];
    if (!prepared || !session || prepared.file !== file ||
        prepared.pageScalingStrategy !== pageScalingStrategy || activeRequest.current ||
        Date.now() >= session.startedAt + ACCOUNT_SESSION_SECONDS * 1000 - 10000) {
      event.preventDefault();
      if (!activeRequest.current) {
        setMessage("Sign-in preparation expired. Preparing a fresh authorization…");
        setPrepareRetry(value => value + 1);
      }
      return;
    }
    // Browser handles the native, noopener provider link *synchronously*
    // within this gesture, without opening a QRed preparation page.
    const request = { controller: new AbortController(), provider: id, session, phase: "authenticating" };
    activeRequest.current = request;
    // Do not re-render or replace the <a> until the browser has performed its
    // trusted native navigation. Chrome may otherwise cancel the link.
    setTimeout(() => {
      if (activeRequest.current !== request || request.controller.signal.aborted) return;
      setMethod(id);
      setAuthenticating(true);
      setLoading(true);
      setCancelling(false);
      setProgress(null);
      setMessage("Complete " + authProvider(id).label + " sign-in. Your PDF remains open in QRed.");
    void (async () => {
      try {
        const result = await attestPagesWithAccount(id, prepared.prepared.pages, {
          popup: null, preparedSession: session, signal: request.controller.signal,
          onIdentity: identity => {
            if (activeRequest.current === request && !request.controller.signal.aborted) setSigningIdentity(identity);
          },
          onStatus: status => {
            if (activeRequest.current === request && request.phase === "authenticating" && !request.controller.signal.aborted) setMessage(status);
          },
          complete: async (receipts, { finalizePdf }) => {
            if (activeRequest.current !== request || request.controller.signal.aborted) throw new Error("Sealing cancelled");
            request.phase = "sealing";
            setAuthenticating(false);
            setCheckingAccount(false);
            setMessage("");
            setProgress({ stage: "signing" });
            return prepared.prepared.finish(receipts, {
              signFinalPdf: finalizePdf,
              signal: request.controller.signal,
              onProgress: update => {
                if (activeRequest.current === request && !request.controller.signal.aborted) setProgress(update);
              },
            });
          },
        });
        if (activeRequest.current !== request || request.controller.signal.aborted) return;
        const { blob, sealResult, flattenedFieldCount } = result;
        const url = URL.createObjectURL(blob);
        const outputName = file.name.replace(/\.pdf$/i, "") + ".qred-sealed.pdf";
        try {
          const link = document.createElement("a");
          link.href = url;
          link.download = outputName;
          link.click();
        } finally { URL.revokeObjectURL(url); }
        if (typeof window !== "undefined" && window.__qredTestMode === true) {
          window.__lastSealResult = sealResult;
        }
        setMessage([
          "Sealed " + file.name + " in this browser.",
          "Download started: " + outputName,
          ...sealingMessages(result),
          ...(flattenedFieldCount ? ["Flattened " + flattenedFieldCount + " form field(s). Check the values in your sealed copy."] : []),
        ].join("\n"));
      } catch (error) {
        if (activeRequest.current === request) setMessage(request.controller.signal.aborted ? "Sealing cancelled." :
          "PDF sealing failed: " + error.message);
      } finally {
        if (activeRequest.current === request) {
          if (request.controller.signal.aborted) setMessage("Sealing cancelled.");
          activeRequest.current = null;
          setLoading(false);
          setAuthenticating(false);
          setCheckingAccount(false);
          setCancelling(false);
          setProgress(null);
          // Settling an attempt must leave a stable result, especially after
          // cancellation. A new sign-in explicitly restarts local PDF work.
          setPreparationPaused(true);
        }
      }
    })();
    }, 0);
  }

  async function sealPdf(selectedMethod = method) {
    const selectedProvider = authProvider(selectedMethod);
    const accountMode = Boolean(selectedProvider);
    if (!file || !selectedMethod || (selectedMethod === "private-key" && !privateKey.trim())) {
      setMessage("Choose a PDF and a sealing method. For local sealing, generate, open, or paste your private key.");
      return;
    }
    if (accountMode) {
      setMessage("Choose one of the prepared sign-in links.");
      return;
    }
    if (activeRequest.current) return;
    const controller = new AbortController();
    const request = { controller };
    activeRequest.current = request;
    setLoading(true);
    setProgress({ stage: "preparing" });
    setCancelling(false);
    setMessage("");
    setSigningIdentity(null);
    setAuthenticating(false);
    try {
      // Private-key/offline sealing never requires an account network request.
      const matchingPublicKey = selectedMethod === "private-key" ? await deriveSigningPublicKey(privateKey) : null;
      if (matchingPublicKey) await validateSigningKeyPair({ privateKey, publicKey: matchingPublicKey });
      if (activeRequest.current !== request || controller.signal.aborted) return;
      const result = await sealPdfInBrowser({
        file, privateKey, publicKey: matchingPublicKey, bootstrapUrl: BOOTSTRAP_URL,
        encodingStrategy: "automatic", pageScalingStrategy, signal: controller.signal,
        onProgress: update => {
          if (activeRequest.current === request && !controller.signal.aborted) setProgress(update);
        },
      });
      const { blob, sealResult, flattenedFieldCount } = result;
      if (activeRequest.current !== request || controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const outputName = file.name.replace(/\.pdf$/i, "") + ".qred-sealed.pdf";
      link.download = outputName;
      link.click();
      URL.revokeObjectURL(url);

      const IS_TEST = typeof window !== "undefined" && window.__qredTestMode === true;
      if (IS_TEST) window.__lastSealResult = sealResult;

      // Keep the confirmation focused on what the user receives. Encoding,
      // QR capacity, timestamps and document IDs remain in the seal itself,
      // not the ordinary success message.
      setMessage([
        `Sealed ${file.name} in this browser.`,
        `Download started: ${outputName}`,
        ...sealingMessages(result),
        ...(flattenedFieldCount ? [`Flattened ${flattenedFieldCount} form field(s). Check the values in your sealed copy.`] : []),
      ].join("\n"));
    } catch (error) {
      if (activeRequest.current === request) setMessage(controller.signal.aborted ? "Sealing cancelled." : `PDF sealing failed: ${error.message}`);
    } finally {
      if (activeRequest.current === request) {
        if (controller.signal.aborted) setMessage("Sealing cancelled.");
        activeRequest.current = null;
        setAuthenticating(false);
        setLoading(false);
        setCancelling(false);
        setProgress(null);
      }
    }
  }

  return (
    <div className="pdf-seal-form">
      <h2 className="seal-form-heading"><QRedMark />Seal PDF</h2>
      {(loading || preparingProviders) && <PdfSealProgress
        progress={loading ? progress : preparationProgress} preparing={!loading}
        active={active} authenticating={authenticating} providerLabel={provider?.label}
        message={message} cancelling={cancelling} onCancel={cancelSealing}
        onCheckSignIn={checkSignInStatus} checkingAccount={checkingAccount} />}
      {message && !loading && <p id="stamp-result" role="status" className={`seal-status${message.includes("failed") ? " seal-status-error" : ""}`}>
        {message}
      </p>}
      <input ref={pdfInput} id="pdf-to-stamp" className="seal-file-input" aria-label="Open PDF"
        type="file" accept="application/pdf" disabled={loading}
        onChange={event => {
          setFile(event.target.files?.[0] || null);
          setPreparationPaused(false);
          setMessage("");
        }} />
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
            setFile(null);
            setPreparationPaused(false);
            setMessage("");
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

      <SealLayoutPicker value={pageScalingStrategy} onChange={value => {
        setPageScalingStrategy(value);
        setPreparationPaused(false);
        setMessage("");
      }} disabled={loading} />

      {onOpenAbout ? <button type="button" className="seal-inline-action seal-about-action" onClick={onOpenAbout}>
        How sealing works<span aria-hidden="true">›</span>
      </button> : <details className="seal-help-details">
        <summary>About seals, privacy and page layouts</summary>
        <p>QRed reads the original PDF locally before sealing. It signs embedded text, lettering recognized in images, and each recorded OCR misreading with its line position. The default layout keeps readable watermarks and adds seal sheets when needed. Those sheets contain a backup of the whole signed document. Spare space can carry a small visual reference. Pages without readable text use a visual or blank reference. Seal-sheet layouts preserve supported form fields and seal their values at signing time. Other layouts flatten those fields.</p>
        <p>Review the saved PDF before sharing. Fine visual details, including digits or faces, may not be preserved in the reference. A printed QR seal alone does not guarantee every visible detail is unchanged.</p>
        <p>For account sealing, QRed receives SHA-256 page and finished-file fingerprints, file length, page counts, and account details, but not your PDF, extracted text, or private key. These commitments are unsalted: QRed's server could recognize repeated pages or files or test guesses about their contents. Your chosen provider receives the login request, not your document fingerprints.</p>
        <p>Account seals include the provider's name, profile name, email, account identifier and signing time, all readable by anyone with the seal. A profile name does not establish legal identity or signing authority. QRed does not independently verify Microsoft or Amazon email ownership. Finished seals can be checked offline.</p>
      </details>}

      <section className="seal-auth-section" aria-label="Sealing identity">
        {loading
          ? <p className="sealing-method-selected">Sealing method: {method === "private-key" ? "Private key (offline)" : provider.label + " login"}</p>
          : <fieldset className="sealing-methods">
            <legend>Sign in to seal</legend>
            <p className="seal-auth-copy">Account sealing sends page and finished-file fingerprints to QRed. Your account name and email are readable in the seals.</p>
            {!file && <p className="seal-auth-copy">Choose a PDF to enable sign-in, or use a private key offline.</p>}
            <div className="sealing-method-grid">
              {Object.entries(AUTH_PROVIDERS).map(([id, account]) => {
                const session = preparedProviders?.sessions?.[id];
                const usable = active && method !== "private-key" && file && !loading && !loadingKeys && session &&
                  Date.now() < session.startedAt + ACCOUNT_SESSION_SECONDS * 1000 - 10000;
                const label = account.button;
                return usable ? <a key={id} href={session.authorize_url}
                  target="_blank" rel="noopener noreferrer" className="account-provider-choice"
                  aria-label={label} onClick={event => startPreparedProvider(event, id)}>
                  <ProviderMark provider={id} /><span>{label}</span>
                </a> : <button key={id} type="button"
                  disabled={!active || method !== "private-key" || loading || loadingKeys}
                  onClick={() => {
                    // Explicitly choosing an account method exits offline mode.
                    // No account request is made until this click (and a PDF is
                    // selected). The final OAuth URL must still be prepared
                    // before the user clicks its link in a second gesture.
                    setMethod(null);
                    setPreparationPaused(false);
                    setSigningIdentity(null);
                    setMessage(file
                      ? `Preparing ${account.label} sign-in. Tap ${account.label} again when ready.`
                      : "Open a PDF, then choose an account provider.");
                  }}
                  aria-pressed="false" aria-label={label}
                  className="account-provider-choice" aria-busy={Boolean(preparingProviders && file && method !== "private-key")}>
                  <ProviderMark provider={id} /><span>{label}</span>
                </button>;
              })}
              <button type="button" className="seal-private-choice" aria-label="Private key (offline)"
                aria-pressed={method === "private-key"}
                onClick={() => { setMethod("private-key"); setPreparationPaused(false); setMessage(""); setSigningIdentity(null); }}
                disabled={loading || loadingKeys}>
                <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
                  <circle cx="8" cy="8" r="5" /><path d="m12 12 9 9m-5-5 3-3m-1 5 3-3" />
                </svg>
                Use a private key · offline
              </button>
            </div>
            {file && method !== "private-key" && preparationPaused &&
              <button type="button" className="seal-secondary-action" onClick={() => {
                setPreparationPaused(false);
                setMessage("");
              }}>Prepare sign-in again</button>}
            {file && method !== "private-key" && prepareError &&
              <p className="seal-status" role="status">{prepareError} <button type="button" className="seal-inline-action" onClick={() =>
                setPrepareRetry(value => value + 1)}>Retry preparation</button></p>}
          </fieldset>}
      </section>
      {usesAccount && signingIdentity && <p className="seal-status" role="status">
        Authenticated as {signingIdentity.email} through {provider.label}.
      </p>}
      {method === "private-key" && <section className="seal-private-section" aria-labelledby="seal-private-heading">
        <h3 id="seal-private-heading">Seal with a private key</h3>
        <p className="seal-auth-copy">Generate or open a private key to sign without an account. Save it securely—QRed cannot recover it.</p>
        <div className="seal-key-start-actions">
          <label htmlFor="signing-private-key-file">Open private key file</label>
          <input id="signing-private-key-file" type="file" accept=".txt,text/plain" onChange={openKeyFile} disabled={loadingKeys || loading} />
          <button type="button" className="seal-secondary-action" onClick={generateKeys} disabled={loadingKeys || loading}>
            {loadingKeys ? "Preparing keys..." : "Generate key pair"}
          </button>
        </div>
        <label className="seal-key-label" htmlFor="signing-private-key">Private Key</label>
        <input
          id="signing-private-key"
          aria-label="Private Key"
          aria-describedby="private-key-help"
          type={showPrivateKey ? "text" : "password"}
          value={privateKey}
          onChange={(e) => { setPrivateKey(e.target.value); reportKeyStatus(""); }}
          placeholder="Open, generate, or paste a private key"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={loadingKeys || loading}
        />
        <small id="private-key-help" className="seal-key-help">Keep secret. Raw 32-byte Ed25519 seed in Base64 or Base64URL; PEM and hex are unsupported.</small>
        <div className="seal-key-actions">
          <button type="button" className="seal-secondary-action" onClick={() => setShowPrivateKey((v) => !v)}>
            {showPrivateKey ? "Hide private key" : "Show private key"}
          </button>
          <button type="button" className="seal-secondary-action" onClick={() => saveKey("private")} disabled={!privateKey.trim() || loadingKeys || loading}>Save private key</button>
        </div>
        <p className="seal-key-help">Save your private key before leaving. The saved file is unencrypted.</p>
        <p className="seal-key-help">Your public key is derived automatically and can be shared for verification.</p>
        <div className="seal-key-actions">
          <button type="button" className="seal-secondary-action" onClick={() => saveKey("public")} disabled={!publicKey.trim() || loadingKeys || loading}>Save public key</button>
          {onUsePublicKey && <button type="button" className="seal-secondary-action" onClick={usePublicKey} disabled={!publicKey.trim() || loadingKeys || loading}>Use public key to verify</button>}
        </div>
        {keyStatus && <p id="signing-key-status" role="status" className={`seal-status${keyError ? " seal-status-error" : ""}`}>{keyStatus}</p>}
        <button type="button" className="seal-primary-action seal-save-action" onClick={() => sealPdf()}
          disabled={loading || loadingKeys} aria-busy={loading}>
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

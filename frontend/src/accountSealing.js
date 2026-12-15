import { decodeFixedBase64, encodeIdentity, MAX_ATTESTATION_PAGES, pageCommitment } from "./attestation.js";
import { encodeBase64Url } from "./sealFormat.js";
import { finalPdfReceiptHeader } from "./finalPdfReceiptFormat.js";
import { authProvider, allowedAuthorizationUrl } from "./authProviders.js";
import { localSigningOnly, requireAccountSigning } from "./signingPolicy.js";
import trustedAuthorities from "./trustedAuthorities.json";
import { ACCOUNT_SESSION_SECONDS } from "./accountAuthLimits.js";

export const accountSealingAvailable = !localSigningOnly && Object.keys(trustedAuthorities).length > 0;
const SESSION_MILLISECONDS = ACCOUNT_SESSION_SECONDS * 1000;
const apiFetch = (...args) => fetch(...args);

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(new Error("Account sealing cancelled")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", aborted); resolve(); }, milliseconds);
    if (signal?.aborted) aborted();
    else signal?.addEventListener("abort", aborted, { once: true });
  });
}

function ensurePages(provider, pages) {
  requireAccountSigning();
  const label = authProvider(provider)?.label;
  if (!label) throw new Error("Unsupported sign-in provider");
  if (!pages.length || pages.length > MAX_ATTESTATION_PAGES) {
    throw new Error(label + " sealing supports documents with 1–100 pages. Use a private key file for larger documents.");
  }
  return label;
}

async function postJson(path, body, fetchImpl, signal, label) {
  requireAccountSigning();
  const response = await fetchImpl(path, { method: "POST", credentials: "same-origin", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || label + " sealing could not be completed");
  return result;
}

// Create a document-bound session only after local PDF extraction.
// The UI can open a branded same-origin preparation tab from the first tap,
// but OAuth navigation must wait for this server-issued, validated URL.
export function prepareAccountSignIn(pages) {
  let pending;
  return async (provider, { signal, fetchImpl = apiFetch } = {}) => {
    const label = ensurePages(provider, pages);
    if (signal?.aborted) throw new Error("Account sealing cancelled");
    pending ??= Promise.all(pages.map(async page =>
      encodeBase64Url(await pageCommitment(page.metadata, page.content))));
    return startSession(provider, label, [...await pending], signal, fetchImpl);
  };
}

export function beginAccountSignIn(provider, pages, options) {
  return prepareAccountSignIn(pages)(provider, options);
}

async function startSession(provider, label, commitments, signal, fetchImpl) {
  if (signal?.aborted) throw new Error("Account sealing cancelled");
  const startedAt = Date.now();
  const authPath = "/api/auth/" + provider;
  const response = await postJson(authPath + "/start", { commitments }, fetchImpl, signal, label);
  const session = { ...response, provider, commitments, startedAt };
  if (signal?.aborted || !allowedAuthorizationUrl(provider, response.authorize_url)) {
    await finishAccountSignIn(provider, session, { fetchImpl });
    throw new Error(signal?.aborted ? "Account sealing cancelled" : "Unexpected sign-in address");
  }
  return session;
}

// A user-initiated resync is helpful on mobile after the provider tab closes
// and the original tab returns from suspension. The server, not the tab-close
// event or a provider postMessage, remains the only source of sign-in truth.
export async function checkAccountSignInStatus(provider, session, { fetchImpl = apiFetch, signal } = {}) {
  const label = authProvider(provider)?.label;
  if (!label || session?.provider !== provider || !session.id || !session.secret) {
    throw new Error("No matching account sign-in session. Prepare the PDF again.");
  }
  return postJson("/api/auth/" + provider + "/status",
    { id: session.id, secret: session.secret }, fetchImpl, signal, label);
}

export async function finishAccountSignIn(provider, session, { fetchImpl = apiFetch } = {}) {
  requireAccountSigning();
  if (!session?.id || !session?.secret) return;
  await fetchImpl("/api/auth/" + provider + "/finish", {
    method: "POST", credentials: "same-origin", keepalive: true,
    signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: session.id, secret: session.secret }),
  }).catch(() => {});
}

export async function attestPagesWithAccount(provider, pages, { popup, signal, onStatus = () => {},
  onIdentity = () => {}, fetchImpl = apiFetch, trusted = trustedAuthorities, preparedSession = null,
  complete } = {}) {
  const label = ensurePages(provider, pages);
  // The UI may already have opened a branded preparation tab and navigated it
  // to this validated provider URL. Poll the server session rather than
  // trusting tab messages. Blocked popups use a native noopener link instead.
  if (!popup && !preparedSession) throw new Error("Allow the " + label + " sign-in window, then try again.");
  const authPath = "/api/auth/" + provider;
  let session = preparedSession;
  let providerOpened = false, statusReady = false, popupClosed = false, completionActive = false;
  const post = (path, body) => postJson(path, body, fetchImpl, signal, label);
  const closePopup = () => {
    if (popupClosed) return;
    popupClosed = true;
    try { popup?.close(); } catch { /* The provider may isolate the popup. */ }
  };
  try {
    if (complete !== undefined && typeof complete !== "function") throw new Error("Invalid account sealing completion");
    if (session) {
      if (session.provider !== provider || !Array.isArray(session.commitments) ||
          session.commitments.length !== pages.length ||
          !allowedAuthorizationUrl(provider, session.authorize_url)) {
        throw new Error("The prepared account sign-in does not match this document.");
      }
      providerOpened = true;
      onStatus("Complete " + label + " sign-in, then return to QRed to finish sealing.");
    } else {
      // Compatibility for clients that have not yet prepared a document-bound
      // account session.
      session = await beginAccountSignIn(provider, pages, { signal, fetchImpl });
      onStatus("Opening " + label + " sign-in. Your PDF and its text stay on this device.");
      popup.location.href = session.authorize_url;
      providerOpened = true;
    }
    const commitments = [...session.commitments];
    const credentials = { id: session.id, secret: session.secret };
    const deadline = session.startedAt + SESSION_MILLISECONDS;
    const assertLive = () => {
      if (signal?.aborted) throw new Error("Account sealing cancelled");
      if (!Number.isFinite(deadline) || Date.now() >= deadline) throw new Error(label + " sign-in expired. Prepare the document again and retry.");
    };
    let identity, timestamp;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("Account sealing cancelled");
      const status = await post(authPath + "/status", credentials);
      if (status.status === "ready") { statusReady = true; identity = status.identity; timestamp = status.timestamp; break; }
      if (status.status === "failed") throw new Error(status.error || label + " sign-in failed");
      // The provider may sever window.opener. Cookies are still shared and
      // polling resumes when mobile users return to the QRed tab.
      await delay(1500, signal);
    }
    if (!identity) throw new Error(label + " sign-in expired. Prepare the document again and retry.");
    if (identity.provider !== provider) throw new Error("Sign-in provider changed during authentication");
    encodeIdentity(identity);
    onIdentity(identity);
    onStatus(label + " sign-in completed. Obtaining document attestations…");
    const receipts = [];
    for (let index = 0; index < pages.length; index += 1) {
      assertLive();
      const receipt = await post("/api/attest/" + provider, { ...credentials, commitments, index });
      assertLive();
      if (!trusted[receipt.key_id]) throw new Error("This QRed authority key is not trusted by this copy of the app. Reload QRed and try again.");
      if (JSON.stringify(receipt.identity) !== JSON.stringify(identity) ||
          receipt.timestamp !== timestamp || (receipts.length && receipt.key_id !== receipts[0].key_id)) throw new Error("Inconsistent document attestation");
      receipts.push({ ...receipt, public_key: trusted[receipt.key_id] });
    }
    closePopup();
    if (!complete) return receipts;
    completionActive = true;
    const finalizePdf = async ({ pdfDigest, pdfLength, originalPages, finalPages } = {}) => {
      if (!completionActive) throw new Error("Account sealing completion has ended");
      assertLive();
      if (originalPages !== commitments.length) throw new Error("Final PDF page count changed after sign-in");
      decodeFixedBase64(pdfDigest, 32);
      finalPdfReceiptHeader({ mode: 4, keyId: receipts[0].key_id, pdfLength,
        originalPages, finalPages, recordRoot: new Uint8Array(32) });
      const result = await post("/api/attest/" + provider + "/finalize", {
        ...credentials, commitments, pdfDigest, pdfLength, originalPages, finalPages,
      });
      assertLive();
      if (!completionActive) throw new Error("Account sealing completion has ended");
      if (result.key_id !== receipts[0].key_id || result.timestamp !== timestamp ||
          JSON.stringify(result.identity) !== JSON.stringify(identity)) throw new Error("Inconsistent final PDF attestation");
      decodeFixedBase64(result.signature, 64);
      // The PDF finisher independently verifies this signature against its own
      // exact bytes and ordered authenticated page records before embedding it.
      return { ...result, public_key: trusted[result.key_id] };
    };
    const result = await complete(receipts, { finalizePdf });
    if (signal?.aborted) throw new Error("Account sealing cancelled");
    return result;
  } finally {
    completionActive = false;
    // Preserve a provider failure page so the user can read its sanitized
    // error, especially on phones where a tab may close otherwise. Only
    // close a verified login, cancellation or rejected/unopened flow.
    if (statusReady || signal?.aborted || !providerOpened) {
      closePopup();
    }
    if (session) await finishAccountSignIn(provider, session, { fetchImpl });
  }
}

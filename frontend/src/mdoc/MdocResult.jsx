import { CredentialEvidence, ReportButton, TestWarning } from "../verifier/ReviewReport.jsx";
import { useEffect, useRef, useState } from "react";
import { MAX_MDOC_BYTES } from "./verify.js";
import { MdocPaperComparison } from "./MdocPaperComparison.jsx";
import { MobileTrustInfo } from "./MobileTrustInfo.jsx";
import { LicenseImage } from "./LicenseImage.jsx";
import { paperClaims } from "./paperFields.js";
import "./mdoc.css";

const stages = {
  choosing: "Select the nearby wallet in the Bluetooth dialog.",
  connecting: "Connecting to the wallet…",
  waiting: "Waiting for the holder to approve sharing on their phone…",
  verifying: "Checking the issuer signature and device proof…",
};

const messages = {
  "bad-qr": "This wallet QR is invalid or unsupported. Ask for a new mobile license QR.",
  "unsupported-browser": "This browser cannot connect to a nearby wallet. Use a browser with Web Bluetooth or open a saved mdoc with File.",
  "unsupported-ble": "This wallet does not offer a compatible Bluetooth connection. Use a proximity reader or open a saved mdoc with File.",
  connection: "Could not connect. Check Bluetooth and browser permissions on this device.",
  timeout: "The wallet connection timed out.",
  disconnected: "The wallet disconnected before sending a complete response.",
  session: "The wallet ended the exchange without a usable response.",
  packet: "The Bluetooth response was invalid or too large.",
  disclosure: "The wallet returned no document fields or sent an unexpected disclosure.",
  "too-large": `Choose an mdoc file no larger than ${MAX_MDOC_BYTES / 1024 / 1024} MiB.`,
  cancelled: "The wallet request ended without a credential.",
  validity: "The credential is outside its validity period.",
  device: "The wallet could not prove possession of the device key for this request.",
  signature: "The issuer signature did not verify.",
  digest: "A disclosed field does not match the issuer’s signed digest.",
  failed: "QRed could not verify this mdoc. It may be damaged or use an unsupported format.",
};

const revocationDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});

function SignerRevocation({ list }) {
  if (!list) return <p>Signer certificate revocation and individual credential status were not checked.</p>;
  const { status, issuer, source, thisUpdate, nextUpdate } = list;
  return <>
    {status === "revoked" ? <p role="alert"><strong>Signer certificate revoked.</strong> Do not rely on this document.</p>
      : status === "unlisted" ? <p>The signer certificate was not on the saved revocation list.</p>
        : <p role="status">{status === "future" ? "The list is dated in the future. Check the device clock."
          : "The saved revocation list is out of date. Update QRed and check again."} Signer certificate status is unknown.</p>}
    <p className="verification-note">
      <strong><bdi>{issuer}</bdi> · Offline revocation list</strong><br />
      Published <time dateTime={thisUpdate}>{revocationDate.format(new Date(thisUpdate))} UTC</time><br />
      Next update due <time dateTime={nextUpdate}>{revocationDate.format(new Date(nextUpdate))} UTC</time><br />
      <bdi>{source}</bdi>
    </p>
    <p>Individual credential status was not checked.</p>
  </>;
}

const documentFields = new Map(paperClaims);
const allFields = [...documentFields.keys()];

function NearbyRequest({ onConnect }) {
  const [selection, setSelection] = useState(allFields);
  return <>
    <p>Compare a mobile driver’s license with a printed document. QRed requests all supported document fields by default,
      including address, date of birth, portrait and signature.</p>
    <details>
      <summary>Review requested fields ({selection.length} of {allFields.length})</summary>
      <fieldset className="mdoc-selection">
        <legend>Mobile driver’s license</legend>
        <button type="button" onClick={() => setSelection(selection.length ? [] : allFields)}>
          {selection.length ? "Clear selection" : "Select all"}
        </button>
        {paperClaims.map(([id, label]) => <label key={id}>
          <input type="checkbox" checked={selection.includes(id)} onChange={event =>
            setSelection(event.target.checked ? [...selection, id] : selection.filter(key => key !== id))} />
          {label}
        </label>)}
      </fieldset>
    </details>
    <p className="verification-note">The holder reviews the request on their phone. QRed keeps shared fields on this device only for this check.</p>
    <div className="photo-actions">
      <button type="button" disabled={!selection.length} onClick={() => onConnect(selection)}>Connect to wallet</button>
    </div>
  </>;
}

function Disclosures({ result: { fields, notProvided } }) {
  const nearby = Boolean(notProvided);
  return <>
    {nearby && <p><strong>{fields.length} of {fields.length + notProvided.length} requested fields shared</strong></p>}
    {notProvided?.length > 0 && <details>
      <summary>Not provided ({notProvided.length})</summary>
      <p>QRed could not compare these fields with the document.</p>
      <ul>{notProvided.map(id => <li key={id}>{documentFields.get(id)}</li>)}</ul>
    </details>}
    <details open={nearby && fields.length <= 6}><summary>Disclosed fields</summary>
      <dl>{fields.map(({ namespace, identifier, value, image }) =>
        <div key={JSON.stringify([namespace, identifier])}>
          <dt>{nearby ? documentFields.get(identifier) :
            <><bdi>{identifier}</bdi> <small>(<bdi>{namespace}</bdi>)</small></>}</dt>
          <dd>{image ? <LicenseImage bytes={image} label={documentFields.get(identifier)} /> : <bdi>{value}</bdi>}</dd>
        </div>)}</dl>
    </details>
  </>;
}

export function MdocResult({ check, active, onPaper, onFinish, onConnect }) {
  const heading = useRef(null);
  const { state, result, fromWallet, nearby, checkedAt } = check;
  const title = state === "verified" ? "Issuer signature verified" : nearby ? "Nearby wallet (experimental)" : "ISO mdoc check";
  useEffect(() => {
    if (active && state !== "checking") {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [active, result, state]);

  return <section className="photo-check mdoc-result" aria-label="ISO mdoc check">
    <h2 tabIndex={-1} ref={heading}>{title}</h2>
    {state === "ready" && <NearbyRequest onConnect={onConnect} />}
    {state === "reading" && <p role="status">Reading wallet QR…</p>}
    {state === "checking" && <p role="status">{nearby ? stages[check.stage] : fromWallet ? "Requesting age 18+ from your wallet…" : "Checking the signed file on this device…"}</p>}
    {messages[state] && <p role={state === "cancelled" ? "status" : "alert"}>{messages[state]}</p>}
    {nearby && messages[state] && <p>Scan a fresh QR with Camera to try again.</p>}
    {state === "revoked" && <SignerRevocation list={check.revocation} />}
    {result && <>
      <TestWarning test={result.testSigner} />
      {fromWallet && !nearby && <p><strong>Age 18 or older</strong> · {result.fields[0].typedValue ? "Yes" : "No"}</p>}
      <p>The disclosed fields match the issuer’s signed digests for <bdi>{result.docType}</bdi>.</p>
      <p><strong>{result.issuerTrusted ? "Recognized issuer" : "Issuer authority unknown"}</strong><br />
        {result.issuerTrusted ? <>This installation trusts <bdi>{result.issuerName}</bdi> for this document type and the disclosed namespaces.</>
          : "This installation could not establish an authorized issuer for these fields."}</p>
      {state === "verified" && result.issuerTrusted && result.issuerSource &&
        <MobileTrustInfo provider={result.issuerSource.provider} release={result.issuerSource} />}
      <SignerRevocation list={result.revocation} />
      <p>{fromWallet ? "The wallet proved possession of the device key for this request."
        : "Holder binding was not checked. A saved file can be copied."}</p>
      {nearby && <p>Device proof does not establish who is holding the phone.</p>}
      <Disclosures result={result} />
      <p className="verification-note">Checked <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString()}</time>.
        {" "}Credential validity: <time dateTime={result.validFrom}>{new Date(result.validFrom).toLocaleString()}</time>
        {" to "}<time dateTime={result.validUntil}>{new Date(result.validUntil).toLocaleString()}</time>.</p>
      <CredentialEvidence.Provider value={{ format: "ISO mdoc", signature: "verified", testMaterial: Boolean(result.testSigner),
        issuerAtScan: result.testSigner ? "test" : result.issuerTrusted ? "recognized" : "unconfirmed",
        deviceAuthenticated: Boolean(result.deviceAuthenticated), signerRevocation: result.revocation?.status ?? "unchecked" }}>
        {!check.paper && <ReportButton makeReport={() => ({ scope: "ISO mdoc", paper: "unchecked" })} />}
        <MdocPaperComparison check={check} active={active} onPaper={onPaper} onFinish={onFinish} />
      </CredentialEvidence.Provider>
    </>}
  </section>;
}

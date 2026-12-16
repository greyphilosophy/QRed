import { ReportButton } from "../verifier/ReviewReport.jsx";
import { useEffect, useRef, useState } from "react";
import { MAX_HEALTH_CARD_FILE_BYTES } from "./limits.js";
import "../external/externalLookup.css";
import "./healthCard.css";

const unknown = "Issuer or signing key unavailable in this VCI snapshot. The signature could not be checked.";
const messages = {
  "too-large": `Choose a SMART Health Card file no larger than ${MAX_HEALTH_CARD_FILE_BYTES / 1024} KiB.`,
  multiple: "Choose a file with one SMART Health Card or scan one card at a time.",
  conflict: "These codes conflict. Start again with codes from one SMART Health Card.",
  unknown,
  declined: unknown + " Open the card again to retry.",
  lookup: "Could not verify the signing key online. The signature remains unchecked. Open the card again to retry.",
  signature: "SMART Health Card signature did not verify.",
  revoked: "This card appears in the revocations supplied with the VCI snapshot.",
  validity: "This card is outside its validity period. Check the date on this device.",
  format: "Could not verify this SMART Health Card. Check that the code is complete and supported.",
};
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const showDate = time => <time dateTime={time}>{date.format(new Date(time))}</time>;

function IssuerLookup({ check, busy }) {
  const { issuerName, url, onLookup, onCancel } = check;
  const loading = check.state === "looking-up";
  return <section className="external-lookup" aria-label="Online key lookup">
    <h3>Look up the signing key online?</h3>
    <p role="status">{loading ? "Requesting public keys from the issuer…" :
      <><strong>Signature unverified.</strong> The issuer’s VCI entry is missing this key.</>}</p>
    <p className="lookup-source">Claimed issuer<strong><bdi>{issuerName}</bdi></strong></p>
    <code dir="ltr">{url}</code>
    <p>Only continue if you recognize this address. QRed will ask this site for its public keys.
      Your card and key ID stay on this device. The site sees your IP address and request time
      and may infer you’re checking a health card.</p>
    <div className="lookup-actions">
      <button type="button" onClick={onLookup} disabled={loading || busy}>{loading ? "Looking up…" : "Look up key"}</button>
      <button type="button" onClick={onCancel}>{loading ? "Cancel lookup" : "Continue offline"}</button>
    </div>
  </section>;
}

function SignedFields({ result }) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Signed fields</summary>
    {expanded && <>
      <p>Valid from {showDate(result.validFrom)}{result.validUntil && <> until {showDate(result.validUntil)}</>} (UTC).</p>
      <p>Selected values from the signed card are shown below. Check them against the original record.</p>
      <dl>{result.fields.map(({ label, value }, index) =>
        <div key={index}><dt>{label}</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
    </>}
  </details>;
}

export function HealthCardResult({ check, source, active, onScanMore, onChooseMore, busy }) {
  const heading = useRef(null);
  const { state, result, code } = check;
  useEffect(() => {
    if (state === "looking-up") {
      if (!active) check.onCancel();
      return;
    }
    if (!active || state === "checking") return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, check, state]);

  return <section className="photo-check health-card" aria-label="SMART Health Card">
    <h2 tabIndex={-1} ref={heading}>{state === "verified" ? "SMART Health Card signature verified" : "SMART Health Card"}</h2>
    {state === "checking" && <p role="status">Checking the signature on your device…</p>}
    {state === "collecting" && <>
      <p role="status">{check.received} of {check.total} QR codes collected.</p>
      <p>Scan the remaining codes from the same card in any order.</p>
      {onScanMore || onChooseMore ? <div className="photo-actions">
        <button type="button" onClick={onScanMore} disabled={busy}>Scan next code</button>
        <button type="button" onClick={onChooseMore} disabled={busy}>Choose next file</button>
      </div> : <p>Scan all parts of this card separately with Camera.</p>}
    </>}
    {active && (state === "missing-key" || state === "looking-up") && <IssuerLookup check={check} busy={busy} />}
    {state === "error" && <p role="alert">{Object.hasOwn(messages, code) ? messages[code] : messages.format}</p>}
    {state === "verified" && <>
      <p><strong><bdi>{result.issuerName}</bdi></strong><br /><bdi>{result.issuerUrl}</bdi></p>
      {result.lookup
        ? <p className="photo-note">Key retrieved from the issuer’s website<br /><bdi dir="ltr">{result.lookup.url}</bdi><br />
          The VCI Directory lists this issuer. Its {showDate(result.snapshotTime)} entry did not include this key.</p>
        : <p className="photo-note">VCI Directory · Offline snapshot {showDate(result.snapshotTime)}<br />
          Issuer keys last retrieved {showDate(result.lastRetrieved)}</p>}
      <p className="photo-note">JWK SHA-256 (base64url)<br /><code>{result.keyId}</code></p>
      {result.sharedKey && <p>Several issuer addresses use this key. The signed card names the issuer shown here.</p>}
      {!result.lookup && result.historical && <p role="status"><strong>Historical key.</strong> The directory retained an older copy of the issuer’s keys. Confirm the issuer independently.</p>}
      <p>Current revocation status and holder identity were not checked.</p>
      {active && <SignedFields result={result} />}
      <ReportButton makeReport={() => ({ scope: "SMART Health Card", signature: "verified",
        credential: source?.index, credentialCount: source?.count, sourcePdfPage: source?.number, directoryAt: result.snapshotTime,
        invisibleText: source?.invisibleText, revocation: "unchecked", paper: "unchecked" })} />
    </>}
  </section>;
}

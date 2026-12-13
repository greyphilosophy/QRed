import { useEffect, useRef, useState } from "react";
import { MAX_HEALTH_CARD_FILE_BYTES } from "./limits.js";
import "./healthCard.css";

const messages = {
  "too-large": `Choose a SMART Health Card file no larger than ${MAX_HEALTH_CARD_FILE_BYTES / 1024} KiB.`,
  multiple: "Choose a file with one SMART Health Card or scan one card at a time.",
  conflict: "These codes conflict. Start again with codes from one SMART Health Card.",
  unknown: "Issuer or signing key unavailable in this VCI snapshot. The signature could not be checked.",
  signature: "SMART Health Card signature did not verify.",
  revoked: "This card appears in the revocations supplied with the VCI snapshot.",
  validity: "This card is outside its validity period. Check the date on this device.",
  format: "Could not verify this SMART Health Card. Check that the code is complete and supported.",
};
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const showDate = time => <time dateTime={time}>{date.format(new Date(time))}</time>;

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

export function HealthCardResult({ check, active, onScanMore, onChooseMore, busy }) {
  const heading = useRef(null);
  const { state, result, code } = check;
  useEffect(() => {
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
      <div className="photo-actions">
        <button type="button" onClick={onScanMore} disabled={busy}>Scan next code</button>
        <button type="button" onClick={onChooseMore} disabled={busy}>Choose next file</button>
      </div>
    </>}
    {state === "error" && <p role="alert">{Object.hasOwn(messages, code) ? messages[code] : messages.format}</p>}
    {state === "verified" && <>
      <p><strong><bdi>{result.issuerName}</bdi></strong><br /><bdi>{result.issuerUrl}</bdi></p>
      <p className="photo-note">VCI Directory · Offline snapshot {showDate(result.snapshotTime)}<br />
        Issuer keys last retrieved {showDate(result.lastRetrieved)}</p>
      {result.sharedKey && <p>Several issuer addresses use this key. The signed card names the issuer shown here.</p>}
      {result.historical && <p role="status"><strong>Historical key.</strong> The directory retained an older copy of the issuer’s keys. Confirm the issuer independently.</p>}
      <p>Current revocation status and holder identity were not checked.</p>
      {active && <SignedFields result={result} />}
    </>}
  </section>;
}

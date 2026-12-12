import { useEffect, useState, useSyncExternalStore } from "react";
import { registryClock } from "../registry/clock.js";
import { freshness } from "../registry/protocol.js";
import { getRegistrySnapshot, subscribeRegistry } from "../registry/sync.js";
import { assessIssuer } from "./authorization.js";

const outcomes = {
  authorized: "Authorized to issue birth certificates.",
  unchecked: "This key is now listed. Scan again to check the signature.",
  unknown: "This issuer is not on the list.",
  key: "This signing key is not authorized for the claimed issuer.",
  type: "This issuer is not authorized to issue birth certificates.",
  suspended: "The issuer’s authorization is suspended.",
  revoked: "The issuer’s authorization has been revoked.",
  excluded: "The saved issuer list excludes this key for every signing date.",
  historical: "The claimed signing date falls within this key’s former authorization period. The date is not independently verified.",
  retired: "The signature matches a retired key. Current authorization is unconfirmed.",
  "key-revoked": "This signing key has been revoked.",
  dates: "The issuer or key is outside its authorization dates.",
  "credential-dates": "Authorization cannot be confirmed for these credential dates.",
  unavailable: "Issuer list unavailable. QRed can’t confirm that this key belongs to an authorized issuer.",
  listed: "The saved list includes this issuer and key for this type of document. Current authorization is unknown.",
  stale: "The issuer list is stale. Current authorization is unknown.",
  expired: "The issuer list has expired. Current authorization is unknown.",
};

function useReviewTime(snapshot, result) {
  const [tick, setTick] = useState(0);
  const { now, checkedAt, deadline, uncertainty } = registryClock(snapshot);
  useEffect(() => {
    const issuer = snapshot?.issuers.find(item => item.id === result.issuer);
    const key = issuer?.keys.find(item => item.id === result.keyId);
    const boundaries = [deadline, result.from, result.created, result.until, result.until - uncertainty, Date.parse(snapshot?.issuedAt),
      Date.parse(snapshot?.refreshAfter), Date.parse(snapshot?.expiresAt), Date.parse(issuer?.effectiveAt),
      Date.parse(issuer?.expiresAt) - uncertainty, Date.parse(key?.effectiveAt), Date.parse(key?.expiresAt) - uncertainty];
    const next = Math.min(now + 60000, ...boundaries.filter(time => time > now));
    const update = () => setTick(n => n + 1);
    const timer = setTimeout(update, Math.max(0, next - now));
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [snapshot, result, tick, now, deadline, uncertainty]);
  return { now, checkedAt };
}

export function IssuerStatus({ result }) {
  const snapshot = useSyncExternalStore(subscribeRegistry, getRegistrySnapshot);
  const { now, checkedAt } = useReviewTime(snapshot, result);
  const state = freshness(snapshot, now);
  const { organization, issuerTrusted, reason, issuerState } = assessIssuer(result, snapshot, now);
  const pending = result.from === undefined ? result.notYetValid : now < result.from || now < result.created;
  const expired = result.until === undefined ? result.expired : now >= result.until;
  const unavailable = result.proofValid !== true;
  return <>
    <div className="birth-issuer" data-recognized={issuerTrusted}>
      <strong role="status">{issuerTrusted ? "Issuer recognized" : "Issuer authority unconfirmed"}</strong>
      {organization && <p>Listed organization · <bdi>{organization}</bdi></p>}
      <p>Claimed issuer <bdi>{result.issuer}</bdi></p>
      {unavailable ? <p role="alert">Signature unchecked. The signing key was unavailable at scan time.</p>
        : <p>{result.keyId?.startsWith("did:web:") ? "Signature matched the issuer-list key used at scan time." :
          "Signature matches the key in this barcode."}</p>}
      <p className="issuer-outcome" aria-live="polite">{result.credentialType === "AamvaDriversLicenseScannableInformation" && reason === "authorized"
        ? "Authorized to issue driver’s license credentials." : result.credentialType === "AamvaDriversLicenseScannableInformation" && reason === "type"
          ? "This issuer is not authorized to issue driver’s license credentials." : outcomes[reason]}</p>
      {(state !== "current" || reason === "excluded") && ["revoked", "suspended"].includes(issuerState) &&
        <p>Last listed authorization was {issuerState}.</p>}
      <p>Individual credential · <span>Revocation status unavailable</span></p>
      {snapshot && <p className="issuer-update">Issuer list updated <time dateTime={snapshot.issuedAt}>
        {new Date(snapshot.issuedAt).toLocaleString()}</time> · {state}</p>}
      {checkedAt && <p>List checked <time dateTime={new Date(checkedAt).toISOString()}>
        {new Date(checkedAt).toLocaleString()}</time>. Later changes may be missing.</p>}
      {snapshot?.schema >= 2 && state !== "current" &&
        <p>Couldn’t confirm the latest list. Check your connection and device clock, then reopen QRed.</p>}
      <details><summary>Signing key</summary><code>{result.keyId}</code></details>
    </div>
    {pending && <p role="alert">Credential or signature is dated in the future.</p>}
    {expired && <p role="alert">This credential has expired.</p>}
  </>;
}

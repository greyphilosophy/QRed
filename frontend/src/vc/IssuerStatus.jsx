import { caExpired } from "./california.js";
import { CredentialStatus } from "./CredentialStatus.jsx";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DomainContext } from "../registry/DomainContext.jsx";
import { registryConfig } from "../registry/config.js";
import { registryClock } from "../registry/clock.js";
import { freshness } from "../registry/protocol.js";
import { getLastRegistryCheck, getRegistrySnapshot, subscribeRegistry } from "../registry/sync.js";
import { CheqdEvidence } from "../external/CheqdSources.jsx";
import { ExternalLookup } from "../external/ExternalLookup.jsx";
import { credentialPlan } from "./issuerKey.js";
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
  listed: "According to the saved list, this key was authorized for this document type on the claimed signing date.",
  undated: "The signed information has no signing date to compare with the key’s authorization period.",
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

export function IssuerStatus({ result, onKeys }) {
  const snapshot = useSyncExternalStore(subscribeRegistry, getRegistrySnapshot);
  const lookup = onKeys && credentialPlan(result, snapshot);
  const { now, checkedAt } = useReviewTime(snapshot, result);
  const lastCheck = checkedAt ?? getLastRegistryCheck(snapshot);
  const state = freshness(snapshot, now);
  const { organization, issuerTrusted, reason, issuerState } = assessIssuer(result, snapshot, now);
  const pending = result.from === undefined ? result.notYetValid : now < result.from || now < result.created;
  const expired = result.until === undefined ? result.expired : now >= result.until;
  const unavailable = result.proofValid !== true;
  const saved = reason === "listed" || reason === "historical";
  const license = result.credentialType === "AamvaDriversLicenseScannableInformation";
  const outcome = result.generic && reason === "authorized" ? "Authorized for this credential type." :
    result.generic && reason === "type" ? "This issuer is not authorized for this credential type." :
    license && reason === "authorized" ? "Authorized to issue driver’s license credentials." :
    license && reason === "type" ? "This issuer is not authorized to issue driver’s license credentials." : outcomes[reason];
  const heading = issuerTrusted ? "Issuer recognized" :
    saved ? "Issuer recognized in saved list" : "Issuer authority unconfirmed";
  const offer = lookup && <ExternalLookup key={lookup.keyId || lookup.did} plan={lookup} onKeys={onKeys} />;
  return <>
    <div className="birth-issuer" data-recognized={issuerTrusted || saved} data-current={issuerTrusted}>
      <strong role="status">{heading}</strong>
      {organization && <p>According to <bdi>{snapshot.authority}</bdi> · Listed organization · <bdi>{organization}</bdi></p>}
      <p>Claimed issuer <bdi>{result.issuer}</bdi></p>
      {unavailable ? <p role="alert">Signature unchecked. The signing key was unavailable at scan time.</p>
        : result.caExpiry ? <p>Signature matches the California DMV barcode key saved with QRed from credentials.dmv.ca.gov.
          Card expiration date (Pacific time) · {result.caExpiry}</p>
        : result.source?.savedAt ? <p>Signature matches a saved cheqd key from {new Date(result.source.savedAt).toLocaleString()}. Current publication is unknown.</p>
        : result.source ? <p>Signature matches a key published via {result.source.provider} at <bdi>{result.source.host}</bdi>.
          {!issuerTrusted && " This lookup does not verify the issuer’s identity or authority."}</p>
        : <p>{result.keyId?.startsWith("did:web:") ? "Signature matched the issuer-list key used at scan time." :
          "Signature matches the key in this barcode."}</p>}
      {!unavailable && <DomainContext source={result.source} listedMethod={issuerTrusted || saved ? result.keyId : null} />}
      {!unavailable && result.source?.id?.split("#")[0] === result.issuer &&
        <CheqdEvidence source={result.source} credentialType={result.credentialType} created={result.created} now={now} />}
      {(snapshot || registryConfig) && <p className="issuer-outcome" aria-live="polite">
        {state === "stale" && !saved && reason !== "excluded" && "Saved list · "}
        {outcome}
      </p>}
      {(state === "expired" || reason === "excluded") && ["revoked", "suspended"].includes(issuerState) &&
        <p>Last listed authorization was {issuerState}.</p>}
      <CredentialStatus result={result} />
      {snapshot && <p className="issuer-update">Issuer list updated <time dateTime={snapshot.issuedAt}>
        {new Date(snapshot.issuedAt).toLocaleString()}</time> · {state === "stale" ? "saved copy" : state}</p>}
      {lastCheck != null && <p className="issuer-update">List checked <time dateTime={new Date(lastCheck).toISOString()}>
        {new Date(lastCheck).toLocaleString()}</time></p>}
      {state === "stale" && <p className="issuer-update">Later changes may be missing.</p>}
      <details key={lookup?.keyId || lookup?.did || "local"}>
        <summary>{lookup && !unavailable ? "Signing key · Check online" : "Signing key"}</summary>
        <code>{result.keyId}</code>
        {result.source?.id && result.source.id !== result.keyId && <p>Published method · <bdi>{result.source.id}</bdi></p>}
        {!unavailable && offer}
      </details>
    </div>
    {unavailable && offer}
    {pending && <p role="alert">Credential or signature is dated in the future.</p>}
    {result.caExpiry && caExpired(result.caExpiry, now) && <p role="alert">This California card has expired.</p>}
    {expired && <p role="alert">This credential has expired.</p>}
  </>;
}

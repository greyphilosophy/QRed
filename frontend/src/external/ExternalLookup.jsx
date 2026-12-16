import { useEffect, useRef, useState } from "react";
import { MAX_ISSUER_DID_BYTES } from "../registry/identifiers.js";
import { ED25519 } from "../signatureProfile.js";
import { planNativeLookup, supportedDidMethods } from "./providers.js";
import { lookupKeys } from "./lookup.js";
import { savedIssuerKeys, useAccreditations } from "./savedAccreditations.js";
import "./externalLookup.css";

export function ExternalLookup({ plan: suggested, algorithm, onKeys }) {
  const [input, setInput] = useState("");
  const [status, setStatus] = useState("");
  const request = useRef(null);
  const accounts = algorithm === ED25519;
  const plan = suggested ?? planNativeLookup(input.trim(), algorithm);
  const loading = status === "loading";
  const { grants } = useAccreditations(plan?.provider === "cheqd");
  const saved = plan?.provider === "cheqd" ? savedIssuerKeys(grants, plan) : [];

  useEffect(() => () => request.current?.abort(), [suggested?.url, suggested?.keyId]);

  function decline() {
    request.current?.abort();
    request.current = null;
    setStatus("offline");
  }

  async function lookUp(offline = false) {
    if (!plan || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setStatus("loading");
    try {
      const keys = offline ? saved : await lookupKeys(plan, { signal });
      if (signal.aborted) return;
      const matched = await onKeys(keys, plan, signal);
      if (!signal.aborted) setStatus(matched ? "" : "missing");
    } catch {
      if (!signal.aborted) setStatus("error");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  if (status === "offline") return <div className="external-lookup declined">
    <button type="button" onClick={() => setStatus("")}>Show online lookup</button>
  </div>;

  return <section className="external-lookup" aria-label="Online key lookup">
    <h3>{saved.length ? "Choose a signing key source" : "Look up the signing key online?"}</h3>
    {!suggested && <>
      <p>This seal has no online address. Enter an identifier you confirmed with the signer.
        {accounts && <> You can also use <bdi>github:username</bdi> or <bdi>gitlab:username</bdi>.</>}</p>
      <label>{accounts ? "Issuer DID or account" : "Issuer DID"}
        <input type="text" autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={MAX_ISSUER_DID_BYTES}
          placeholder="did:web:issuer.example" value={input} disabled={loading}
          onChange={event => { setInput(event.target.value); setStatus(""); }} />
      </label>
      {input && !plan && <p>Enter a {supportedDidMethods} identifier{accounts && ", github:username or gitlab:username"}.</p>}
    </>}
    {plan && <>
      <p className="lookup-source">Key source · {plan.provider}<strong dir="ltr">{plan.host}</strong></p>
      {plan.accountId
        ? <p>QRed will send this username to {plan.provider} to check the account’s public signing keys.</p>
        : <p>QRed will ask this third party for the key linked to this public identifier.</p>}
      <code dir="ltr">{plan.accountId || plan.did}</code>
      <p>Only continue if you recognize the source. A unique identifier could reveal which document you’re checking.
        The site sees your IP address and request time. Your document stays on this device.</p>
    </>}
    {!!saved.length && <>
      <p>A saved cheqd key is available on this device. The issuer may have changed its keys since it was saved.</p>
      <div className="lookup-actions">
        <button type="button" disabled={loading} onClick={() => lookUp(true)}>Use saved cheqd key offline</button>
      </div>
    </>}
    {status === "error" && <p role="alert">Couldn’t read the key source. Check your connection or try again later.</p>}
    {status === "missing" && <p role="alert">No matching document signing key was found at this source.</p>}
    <div className="lookup-actions">
      <button type="button" onClick={() => lookUp()} disabled={!plan || loading}>{loading ? "Looking up…" : saved.length ? "Look up key online" : "Look up key"}</button>
      <button type="button" onClick={decline}>{loading ? "Cancel lookup" : saved.length ? "Skip key check" : "Continue offline"}</button>
    </div>
  </section>;
}

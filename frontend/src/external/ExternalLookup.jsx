import { useEffect, useRef, useState } from "react";
import { MAX_ISSUER_DID_BYTES } from "../registry/identifiers.js";
import { supportedDidMethods } from "./providers.js";
import { lookupKeys, planLookup } from "./lookup.js";
import "./externalLookup.css";

export function ExternalLookup({ identifier, onKeys }) {
  const [input, setInput] = useState("");
  const [status, setStatus] = useState("");
  const request = useRef(null);
  const plan = planLookup(identifier || input.trim());
  const loading = status === "loading";

  useEffect(() => () => request.current?.abort(), [identifier]);

  function decline() {
    request.current?.abort();
    request.current = null;
    setStatus("offline");
  }

  async function lookUp() {
    if (!plan || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setStatus("loading");
    try {
      const keys = await lookupKeys(plan, { signal });
      if (signal.aborted) return;
      const matched = await onKeys(keys, plan, signal);
      if (!signal.aborted) setStatus(matched ? "" : "missing");
    } catch {
      if (!signal.aborted) setStatus("error");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  if (identifier && !plan) return null;
  if (status === "offline") return <div className="external-lookup declined">
    <button type="button" onClick={() => setStatus("")}>Show online lookup</button>
  </div>;

  return <section className="external-lookup" aria-label="Online key lookup">
    <h3>Look up the signing key online?</h3>
    {!identifier && <>
      <p>This seal has no online address. If the issuer gave you a public identifier, enter it here.</p>
      <label>Issuer DID
        <input type="text" autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={MAX_ISSUER_DID_BYTES}
          placeholder="did:web:issuer.example" value={input} disabled={loading}
          onChange={event => { setInput(event.target.value); setStatus(""); }} />
      </label>
      {input && !plan && <p>Enter a {supportedDidMethods} identifier.</p>}
    </>}
    {plan && <>
      <p className="lookup-source">Key source · {plan.provider}<strong dir="ltr">{plan.host}</strong></p>
      <p>QRed will ask this third party for the key linked to this public identifier.</p>
      <code dir="ltr">{plan.did}</code>
      <p>Only continue if you recognize the source. A unique identifier could reveal which document you’re checking.
        The site sees your IP address and request time. Your document stays on this device.</p>
    </>}
    {status === "error" && <p role="alert">Couldn’t read the key source. Check your connection or try again later.</p>}
    {status === "missing" && <p role="alert">No matching document signing key was found at this source.</p>}
    <div className="lookup-actions">
      <button type="button" onClick={lookUp} disabled={!plan || loading}>{loading ? "Looking up…" : "Look up key"}</button>
      <button type="button" onClick={decline}>{loading ? "Cancel lookup" : "Continue offline"}</button>
    </div>
  </section>;
}

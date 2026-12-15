import { useState } from "react";
import { downloadJson } from "./download.js";
import { deploymentEvidence, environmentReview } from "./evidence.js";
import { restrictedRegistryStatus } from "../registry/sync.js";
import { locked } from "./profile.js";
import { RegistryOperator } from "./RegistryOperator.jsx";

export function Evidence() {
  const [port, setPort] = useState(false);
  const [responses, setResponses] = useState({});
  const { record, questions } = environmentReview(navigator.userAgent, port, responses);
  const { candidate } = record;
  const registry = restrictedRegistryStatus();
  return <>
    <p>Ed25519 issuer registry · {registry.state === "verified"
      ? <>Version {registry.version} · {registry.issuerCount} issuers · {registry.freshness} at last check</>
      : registry.state === "rejected" ? "Release rejected. Issuer list unavailable." : "No signed release configured."}</p>
    {locked && import.meta.env.VITE_QRED_REGISTRY_OPERATOR === "1" && <RegistryOperator />}
    <details>
      <summary>Deployment evidence</summary>
      <p>{locked ? "Restricted build" : "Optional restricted session"} · {candidate
        ? <>Possible Table 3 match. Confirm {candidate.browser} {candidate.major}, {candidate.system} {candidate.systemVersion} and {candidate.hardware}.</>
        : "No Table 3 match from browser information."}</p>
      <p>The deployment owner must review the evidence. Completing this checklist grants no approval.</p>
      <label><input type="checkbox" checked={port} onChange={event => { setPort(event.target.checked); setResponses({}); }} />
        Review a user port under CMVP §7.9.2</label>
      {Object.entries(questions).map(([key, prompt]) => <label key={key}>
        <input type="checkbox" checked={responses[key] === true} onChange={event => setResponses({ ...responses, [key]: event.target.checked })} />
        {prompt}
      </label>)}
      <p>{record.checklistComplete ? "Checklist complete. Independent review required." : "Review incomplete."} The unsigned report includes this tab’s operation counts, release identifiers, possible configuration match and checklist. It excludes documents, account details and private keys.</p>
      <button type="button" onClick={() => downloadJson("qred-deployment-evidence.json", deploymentEvidence(port, responses))}>Save evidence report</button>
    </details>
  </>;
}

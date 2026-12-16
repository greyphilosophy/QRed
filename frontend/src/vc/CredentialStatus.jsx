import { useEffect, useState } from "react";
import { useStatusLists } from "../registry/StatusSources.jsx";
import { evaluateStatus } from "./statusEntries.js";

const labels = { revocation: "Revocation", suspension: "Suspension", refresh: "Update" };
const warnings = {
  revocation: "Credential revoked. Do not accept it.",
  suspension: "Credential suspended. Do not accept it while suspended.",
  refresh: "Newer version issued. This alone does not invalidate this copy.",
};

function Evidence({ item }) {
  const { purpose, state, lastSet, id, issued } = item;
  const label = labels[purpose];
  if (state === "unavailable") return <p><span>{label} status unavailable</span></p>;
  const warning = lastSet && purpose !== "refresh";
  return <div>
    {state === "stale" ? <p role={warning ? "alert" : undefined}>{label} list out of date. Current status unknown.
      {lastSet && " The saved list flagged " + (purpose === "refresh" ? "a newer version" : purpose) + "."}</p>
      : state === "set" ? <p role={purpose === "refresh" ? "status" : "alert"}>{warnings[purpose]}</p>
        : <p>{label} not flagged in the saved list.</p>}
    <p className="issuer-update">As of {new Date(issued).toLocaleString()} · <bdi>{id}</bdi></p>
  </div>;
}

export function CredentialStatus({ result }) {
  const enabled = result.proofValid === true && !!result.statusEntries?.length;
  const { lists, loading, damaged } = useStatusLists(enabled);
  const [, tick] = useState(0);
  const now = Date.now();
  const evidence = evaluateStatus(result, lists, now);
  const next = Math.min(...evidence.map(item => item.deadline).filter(time => time > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => tick(n => n + 1), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);
  if (!enabled) return <p>Individual credential · <span>Revocation status unavailable</span></p>;
  return <div aria-live="polite">
    <p className="issuer-outcome">Individual credential</p>
    {loading ? <p>Checking saved lists…</p> : <>
      {!evidence.some(item => item.purpose === "revocation") && <p>Revocation status unavailable</p>}
      {evidence.map(item => <Evidence key={item.purpose} item={item} />)}
      {damaged && <p role="alert">Saved status data could not be verified.</p>}
      {evidence.some(item => ["stale", "unavailable"].includes(item.state)) &&
        <p>Check with the issuer or add a current list under About QRed → Offline sources.</p>}
    </>}
  </div>;
}

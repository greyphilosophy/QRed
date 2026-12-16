import { useEffect, useMemo, useState } from "react";
import { downloadJson } from "../restricted/download.js";
import { auditEntries, auditRecord } from "./auditEntries.js";

const groups = {
  mobile: "Mobile license certificates", crl: "Signer revocation lists",
  printed: "Recovered printed-card keys", status: "Public status list keys", account: "QRed account key",
  vci: "SMART Health Card keys", dotgov: "Government domains", ror: "Research organizations", fdic: "Bank websites",
};
const links = { source: "Public source", publication: "Related publication", signature: "Detached signature", alsoListedBy: "Also in Universal Verify" };
const labels = {
  identifier: "Identifier", recordId: "Directory ID", keyId: "Key ID", publicKeyMultibase: "Multikey",
  retrievedAt: "Retrieved", checkedAt: "Checked for inclusion", publishedAt: "Published", effectiveAt: "Effective",
  number: "List number", thisUpdate: "Issued", nextUpdate: "Update due", revocationCounter: "Revocation counter",
  issuerCount: "Issuer URLs listing this key", issuerSha256: "Signing certificate SHA-256",
  sourceMd5: "Publisher’s archive MD5", downloadSha256: "Download SHA-256", snapshotSha256: "Snapshot SHA-256", sourceSha256: "Original file SHA-256",
};
const pageSize = 8;

function Evidence({ index, row }) {
  const [record, setRecord] = useState();
  useEffect(() => {
    let active = true;
    auditRecord(index, row).then(data => { if (active) setRecord(data); }, () => { if (active) setRecord(null); });
    return () => { active = false; };
  }, [index, row]);
  if (!record) return <p role="status">{record === null ? "Could not prepare this record." : "Preparing record…"}</p>;
  return <>
    <p>Published by <strong><bdi>{record.publisher}</bdi></strong></p>
    <p>{record.method}</p>
    {record.sha256 && <p>{record.fingerprintOf} · SHA-256<br /><code>{record.sha256}</code></p>}
    <dl>{Object.entries(labels).map(([key, label]) => record[key] !== undefined &&
      <div key={key}><dt>{label}</dt><dd><bdi>{record[key]}</bdi></dd></div>)}</dl>
    {Object.entries(links).map(([key, label]) => record[key] &&
      <p key={key}>{label}<br /><a href={record[key]} target="_blank" rel="noopener noreferrer">{record[key]}</a></p>)}
    <button className="qred-secondary-action" type="button" onClick={() => downloadJson("qred-audit-record.json", record)}>Save audit record</button>
  </>;
}

function Entries({ index }) {
  const [kind, setKind] = useState("mobile");
  const [query, setQuery] = useState("");
  const [start, setStart] = useState(0);
  const [selected, select] = useState(null);
  const entries = useMemo(() => auditEntries(index.audit, kind), [index, kind]);
  const found = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? entries.filter(row => Object.values(row).some(value =>
      typeof value === "string" && value.toLowerCase().includes(term))) : entries;
  }, [entries, query]);
  function changePage(offset) {
    setStart(offset);
    select(null);
  }
  return <>
    <p>Search this copy offline. Opening a source link contacts the publisher. Saved records contain public data only.</p>
    <label>Source group
      <select value={kind} onChange={event => { setKind(event.target.value); setQuery(""); changePage(0); }}>
        {Object.entries(groups).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <label>Search by name, domain or identifier
      <input type="search" value={query} autoComplete="off" spellCheck="false" maxLength={512}
        onChange={event => { setQuery(event.target.value); changePage(0); }} />
    </label>
    <p role="status">{found.length ? (start + 1) + "–" + Math.min(start + pageSize, found.length) + " of " + found.length
      : "No matching entries in this group."}</p>
    {found.slice(start, start + pageSize).map(row => <div key={row.identifier + (row.keyId ?? "")} className="audit-row">
      <button type="button" aria-expanded={selected === row} onClick={() => select(selected === row ? null : row)}>
        <strong><bdi>{row.name}</bdi></strong>{row.province && " · " + row.province}<br />
        <bdi>{row.kind === "mobile" || row.kind === "crl" ? row.sha256.slice(0, 12) + "…" : row.identifier}</bdi>
        {row.keyId && " · " + row.keyId.slice(0, 10) + "…"}<br />{row.use}
      </button>
      {selected === row && <Evidence index={index} row={row} />}
    </div>)}
    {found.length > pageSize && <div className="audit-pages">
      <button className="qred-secondary-action" type="button" disabled={!start} onClick={() => changePage(start - pageSize)}>Previous entries</button>
      <button className="qred-secondary-action" type="button" disabled={start + pageSize >= found.length} onClick={() => changePage(start + pageSize)}>Next entries</button>
    </div>}
  </>;
}

export function RegistryAudit({ index }) {
  const [open, setOpen] = useState(false);
  return <details className="registry-audit" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Audit individual entries</summary>
    {open && <Entries index={index} />}
  </details>;
}

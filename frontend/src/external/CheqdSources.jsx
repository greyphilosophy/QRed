import { useEffect, useRef, useState } from "react";
import { restricted } from "../restricted/profile.js";
import { accreditationPlan, accreditorPlan, findAccreditations, readAccreditation } from "./accreditation.js";
import { forgetAccreditation, saveAccreditation, useAccreditations } from "./savedAccreditations.js";
import { lookupKeys, planLookup } from "./lookup.js";
import "./externalLookup.css";

const date = time => new Date(time).toLocaleString();

function Scope({ grant, scopes = grant.scopes }) {
  return <>
    {scopes.map(({ types, schemaId, limitJurisdiction }, index) =>
      <div key={index} className="cheqd-scope">
        <strong>Listed types</strong> · <bdi>{types.join(", ")}</bdi><br />
        {limitJurisdiction && <>Jurisdiction limit · <bdi>{limitJurisdiction}</bdi><br /></>}
        Schema · <bdi>{schemaId}</bdi>
      </div>)}
    <p>From {date(grant.from)}{Number.isFinite(grant.until) ? " until " + date(grant.until) : " · No end date stated"}</p>
    <p>Accreditor · <bdi>{grant.authority}</bdi><br />Key SHA-256 · <code>{grant.fingerprint}</code></p>
  </>;
}

function Issuer({ grant }) {
  return <p>Issuer · {grant.name && <><bdi>{grant.name}</bdi><br /></>}<bdi>{grant.did}</bdi></p>;
}

function SourceManager() {
  const { raw, grants, damaged, loading } = useAccreditations();
  const [address, setAddress] = useState("");
  const [choices, setChoices] = useState([]);
  const [label, setLabel] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef(null);
  const input = address.trim().replace(/^https:\/\/resolver\.cheqd\.net\/1\.0\/identifiers\//, "");
  const plan = accreditationPlan(input);
  const owner = accreditorPlan(input);
  useEffect(() => () => request.current?.abort(), []);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setChoices([]);
    setPreview(null);
    setError("");
    setNotice("");
  }

  async function run(operation, failure) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation(controller.signal);
    } catch {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function find() {
    setChoices([]);
    return run(async signal => {
      const records = await findAccreditations(input, signal);
      if (signal.aborted) return;
      setChoices(records);
      if (!records.length) setNotice("No supported accreditations were listed. You can enter a resource address directly.");
    }, "Couldn’t read this accreditor’s public records.");
  }

  function check(input) {
    setChoices([]);
    setPreview(null);
    return run(async signal => {
      const grant = await readAccreditation(input, signal);
      if (signal.aborted) return;
      setLabel(grants.find(item => item.authority === grant.authority)?.label ?? "");
      setPreview(grant);
    }, "Couldn’t verify this accreditation. Check the address, connection, signature and dates. Existing copies are unchanged.");
  }

  function save() {
    return run(async signal => {
      const keys = await lookupKeys(planLookup(preview.did), { signal });
      await saveAccreditation(raw, preview, label.trim(), keys, signal);
      if (signal.aborted) return;
      setPreview(null);
      setAddress("");
      setNotice("Accreditation and issuer keys saved for offline checks.");
    }, "Couldn’t save this source. Check the issuer’s signing keys, storage and existing accreditor fingerprint. An older or conflicting record cannot replace a saved one.");
  }

  function forget(input) {
    cancel();
    try { forgetAccreditation(raw, input); }
    catch { setError("Couldn’t remove the saved copy. Check site storage."); }
  }

  return <div className="external-lookup cheqd-manager">
    <p>Enter an accreditor’s mainnet DID or accreditation address. Get it from an organization you trust. Anyone can publish on cheqd.</p>
    <label>cheqd accreditation address
      <input value={address} maxLength={380} disabled={busy} spellCheck={false} autoComplete="off" autoCapitalize="none"
        placeholder="did:cheqd:mainnet:…/resources/…"
        onChange={event => { cancel(); setAddress(event.target.value); }} />
    </label>
    {address && !plan && !owner && <p>Use a mainnet DID, resource ID path or named accreditation to attest.</p>}
    <p>{owner ? "Finding records sends the accreditor ID" : "Checking sends the accreditor ID and resource address"} to <strong>resolver.cheqd.net</strong>.
      The service sees your IP address and request time. No document is sent.</p>
    {(plan || owner) && <code>{input}</code>}
    {!!choices.length && <label>Choose a record to check · names are unverified
      <select value="" onChange={event => { setAddress(event.target.value); setChoices([]); }}>
        <option disabled value="">Choose an accreditation</option>
        {choices.map(record => <option key={record.address} value={record.address}>
          {record.name} · {record.address.split("/").at(-1)}
        </option>)}
      </select>
    </label>}
    {preview && <>
      <h3>Signed accreditation</h3>
      <Issuer grant={preview} />
      <Scope grant={preview} />
      <p>Check the accreditor and fingerprint independently. QRed has not checked the parent chain, jurisdiction, schema or revocation status.</p>
      <label>Your label for the accreditor
        <input value={label} disabled={busy} autoComplete="off" maxLength={64} onChange={event => setLabel(event.target.value)} />
      </label>
      <p>Saving sends the issuer ID above to resolver.cheqd.net and keeps the signed public record, your label, dates and public keys in this browser until removed. Anyone using this browser profile can see them.</p>
    </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="lookup-actions">
      {preview ? <button type="button" disabled={busy || loading || !label.trim()} onClick={save}>
        {busy ? "Saving…" : "Save with issuer keys"}</button> :
        owner ? <button type="button" disabled={busy} onClick={find}>{busy ? "Finding…" : "Find accreditations"}</button> :
        <button type="button" disabled={busy || loading || !plan} onClick={() => check(input)}>
          {busy ? "Checking…" : "Check accreditation"}</button>}
      {(busy || preview) && <button type="button" onClick={cancel}>Cancel</button>}
    </div>
    {grants.map(grant => <div className="cheqd-entry" key={grant.address}>
      <strong>Your label · <bdi>{grant.label}</bdi></strong>
      <Issuer grant={grant} />
      <p>Saved copy · {date(grant.checkedAt)} · Later changes may be missing.</p>
      <code>{grant.address}</code>
      <details><summary>Source and scope</summary>
        <Scope grant={grant} />
        {grant.keys.map(key => <p key={key.id}>{key.algorithm} · <bdi>{key.id}</bdi></p>)}
      </details>
      <div className="lookup-actions">
        <button type="button" disabled={busy} onClick={() => { setAddress(grant.address); check(grant.address); }}>Check again</button>
        <button type="button" disabled={busy} onClick={() => forget(grant.address)}>Forget source</button>
      </div>
    </div>)}
    {damaged && <details><summary>Some saved records could not be verified</summary>
      <p>These records are ignored. Removing all cheqd sources also removes usable copies.</p>
      <button type="button" disabled={busy} onClick={() => forget()}>Remove all cheqd sources</button>
    </details>}
  </div>;
}

export function CheqdSources() {
  const [open, setOpen] = useState(false);
  return !restricted && <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>cheqd accreditations</summary>
    {open && <SourceManager />}
  </details>;
}

function Matches({ source, credentialType, created, now = Date.now() }) {
  const { grants, loading } = useAccreditations();
  if (loading) return <p className="photo-note">Checking saved accreditations…</p>;
  const matches = grants.filter(grant => grant.did === source.id.split("#")[0]);
  if (!matches.length) return <p className="photo-note">You can add an independent accreditation in the main app under About QRed → cheqd accreditations.</p>;
  return matches.map(grant => {
    const scopes = grant.scopes.filter(scope => !credentialType || scope.types.includes(credentialType));
    const outside = now < grant.from || now >= grant.until;
    const warning = !credentialType ? "This accreditation does not cover QRed seals." :
      !scopes.length ? "This credential type is not listed." :
      outside ? "" :
      !Number.isFinite(created) ? "No signing date to compare." :
      created > now ? "The claimed signing date is in the future." :
      created < grant.from || created >= grant.until ? "The signing date falls outside this accreditation." :
      "The credential type and claimed signing date match this entry.";
    return <div key={grant.address} className="cheqd-entry">
      <p>According to <strong><bdi>{grant.label}</bdi></strong> (your label),
        {grant.name ? <> this signing identifier is listed for <bdi>{grant.name}</bdi>.</> :
          " this signing identifier is listed in a signed accreditation. No issuer name was supplied."}</p>
      <p>{outside && "The accreditation is outside its validity dates. "}{warning} Current authority and revocation status are unconfirmed.</p>
      <details><summary>Saved cheqd record · {date(grant.checkedAt)}</summary>
        <Scope grant={grant} scopes={scopes.length ? scopes : grant.scopes} />
        <p>Later changes may be missing. Parent chain, schema and jurisdiction have not been verified.</p>
        <code>{grant.address}</code>
      </details>
    </div>;
  });
}

export function CheqdEvidence(props) {
  if (restricted || props.source?.provider !== "cheqd") return null;
  return <Matches {...props} />;
}

import { useEffect, useState, useSyncExternalStore } from "react";
import { forgetStatusList, listLimit, readStatusCache, refreshStatusLists, saveStatusList, subscribeStatus, verifiedStatusCache } from "./statusCache.js";
import { utf8 } from "../byteCodec.js";
import { fingerprint } from "./transport.js";
import mirrors from "./statusMirrors.json" with { type: "json" };

const disabled = () => null;

export function useStatusLists(enabled) {
  const raw = useSyncExternalStore(subscribeStatus, enabled ? readStatusCache : disabled);
  const [cache, setCache] = useState(null);
  useEffect(() => {
    let active = true;
    if (raw !== null) verifiedStatusCache(raw).then(value => { if (active) setCache({ raw, ...value }); });
    else setCache(null);
    return () => { active = false; };
  }, [raw]);
  return raw !== null && cache?.raw === raw ? cache : { lists: [], loading: raw !== null };
}

function SavedEvidence({ list }) {
  const [digest, setDigest] = useState();
  useEffect(() => {
    let active = true;
    fingerprint(utf8.encode(JSON.stringify(list.credential))).then(value => {
      if (active) setDigest(value);
    }, () => { if (active) setDigest("Unavailable"); });
    return () => { active = false; };
  }, [list]);
  return <p className="qred-directory-dates">
    Saved on this device · {list.savedAt ? new Date(list.savedAt).toLocaleString() : "Date unavailable"}<br />
    Verified with <bdi>{list.publicKeyMultibase}</bdi><br />
    Signed list SHA-256 (compact JSON)<br /><code>{digest}</code>
  </p>;
}

export function StatusSources() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { lists, damaged, loading } = useStatusLists(true);

  async function save(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    setBusy(true);
    setMessage("Checking the signed list…");
    try {
      if (file.size > listLimit) throw Error();
      await saveStatusList(new Uint8Array(await file.arrayBuffer()));
      setMessage("Signed list saved for offline use.");
    } catch {
      setMessage("List not saved. Check its format, signature and dates. Use the latest list and allow browser storage.");
    } finally { setBusy(false); }
  }

  async function refresh() {
    setBusy(true);
    setMessage("Checking for current lists…");
    try {
      const saved = await refreshStatusLists();
      setMessage(saved === mirrors.length ? "Signed lists checked. See the dates below."
        : "Some lists could not be updated. Check the saved dates and retry when online.");
    } finally { setBusy(false); }
  }

  async function forget(identity) {
    setBusy(true);
    try {
      await forgetStatusList(identity);
      setMessage("Status data removed.");
    } catch { setMessage("Could not remove status data. Check browser storage settings."); }
    finally { setBusy(false); }
  }

  return <details className="credential-sources">
    <summary>W3C credential status lists</summary>
    <p>Save a signed public list from the issuer to check for revocation, suspension or a newer version.
      Choose a list only. Keep personal documents and private keys out of this file.</p>
    <p>Lists stay in this browser until removed. Import a newer copy to update it. A scan never requests a list.</p>
    {mirrors.length > 0 && <>
      <p>QRed saves these lists automatically from this site when online. Removed lists can return.</p>
      <ul>{mirrors.map(source => <li key={source.path}>{source.label || source.issuer} · {source.purpose}</li>)}</ul>
      <button type="button" disabled={busy || damaged} onClick={refresh}>Refresh status lists</button>
    </>}
    <label>Save a signed status list (JSON, up to 256 KiB)
      <input type="file" accept=".json,.jsonld,application/json,application/vc+ld+json" onChange={save} disabled={busy || damaged} />
    </label>
    <p role="status">{message || (loading ? "Checking saved lists…" : "")}</p>
    {damaged && <>
      <p role="alert">Saved lists could not be verified. Remove them and import current copies.</p>
      <button type="button" disabled={busy} onClick={() => forget()}>Remove damaged status data</button>
    </>}
    {lists.map(list => <div className="qred-directory-dates" key={list.identity + list.issued}>
      <p><strong>{list.purposes.join(", ")}</strong> · <bdi>{list.issuer}</bdi><br />
        <bdi>{list.id}</bdi><br />Signed version {new Date(list.issued).toLocaleString()}<br />
        {list.withheldAt ? "Update could not be saved. Free storage and retry." :
          "Update by " + new Date(list.deadline).toLocaleString()}</p>
      <SavedEvidence list={list} />
      <button type="button" disabled={busy} onClick={() => forget(list.identity)}>Forget list</button>
    </div>)}
  </details>;
}

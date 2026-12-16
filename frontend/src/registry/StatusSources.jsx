import { useEffect, useState, useSyncExternalStore } from "react";
import { forgetStatusList, listLimit, readStatusCache, saveStatusList, subscribeStatus, verifiedStatusCache } from "./statusCache.js";
import { californiaPreference, refreshCalifornia, setCaliforniaUpdates, subscribeCalifornia } from "./californiaStatus.js";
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

function CaliforniaUpdates() {
  const preference = useSyncExternalStore(subscribeCalifornia, californiaPreference);
  const [error, setError] = useState(false);
  function toggle() {
    try { setCaliforniaUpdates(!preference); setError(false); }
    catch { setError(true); }
  }
  return <div>
    <p><strong>California DMV revocation lists</strong></p>
    <p>Allow this browser to contact api.credentials.dmv.ca.gov now and daily at 4:20 a.m. Pacific
      or when QRed next opens online. DMV sees the app origin, your IP address and request time. No card data or scan index is sent.
      Automatic coverage includes series 1, list 39 only. Removed lists can return while updates are on.</p>
    <label><input type="checkbox" checked={Boolean(preference)} onChange={toggle} /> Update California DMV lists daily</label>
    {preference && <>
      <button type="button" onClick={() => refreshCalifornia(true).catch(() => setError(true))}>Refresh California lists</button>
      <p aria-live="polite">{preference.endsWith(" saved") ? "Last California download succeeded. Check the signed dates below."
        : preference.endsWith(" failed") ? "California update incomplete. Check the saved dates and retry."
          : "Waiting for a California update."}</p>
    </>}
    {error && <p role="alert">Check browser storage and Web Locks support.</p>}
  </div>;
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
    <CaliforniaUpdates />
    {mirrors.length > 0 && <p>This deployment also checks configured lists at startup and hourly. Removed lists may return.</p>}
    <label>Save a signed status list (JSON, up to 256 KiB)
      <input type="file" accept=".json,.jsonld,application/json,application/vc+ld+json" onChange={save} disabled={busy || damaged} />
    </label>
    <p role="status">{message || (loading ? "Checking saved lists…" : "")}</p>
    {damaged && <>
      <p role="alert">Saved lists could not be verified. Remove them and import current copies.</p>
      <button type="button" disabled={busy} onClick={() => forget()}>Remove damaged status data</button>
    </>}
    {lists.map(list => <div key={list.identity}>
      <p><strong>{list.purposes.join(", ")}</strong> · <bdi>{list.issuer}</bdi><br />
        <bdi>{list.id}</bdi><br />Signed version {new Date(list.issued).toLocaleString()}<br />
        {list.withheldAt ? "Update could not be saved. Free storage and retry." :
          "Update by " + new Date(list.deadline).toLocaleString()}</p>
      <button type="button" disabled={busy} onClick={() => forget(list.identity)}>Forget list</button>
    </div>)}
  </details>;
}

import { useState, useSyncExternalStore } from "react";
import { normalizeSigningKey } from "../signingKeys.js";
import {
  editRememberedKey, labelLimit, rememberKey, rememberedKeys, subscribeRememberedKeys, validLabel,
} from "./rememberedKeys.js";
import "./rememberedKeys.css";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function KeyControls({ entry, publicKey, source, showFingerprint = false }) {
  const [mode, setMode] = useState(null);
  const [label, setLabel] = useState(entry?.label ?? "");
  const [error, setError] = useState("");
  function changeMode(next) {
    setMode(next);
    setLabel(entry?.label ?? "");
    setError("");
  }
  function save(event) {
    event.preventDefault();
    const next = mode === "forget" ? null : label.trim();
    if (next !== null && !validLabel(next)) {
      setError("Enter a short label using visible characters.");
      return;
    }
    try {
      const message = entry ? editRememberedKey(entry, next) : rememberKey(publicKey, next, source);
      if (message) setError(message);
      else changeMode(null);
    } catch {
      setError("Could not update the key list. Check your browser’s site storage settings.");
    }
  }
  return <div className="personal-key">
    {entry && <>
      <div><strong>Your label · <bdi>{entry.label}</bdi></strong></div>
      <div className="personal-key-info">
        Saved in this browser on <time dateTime={entry.savedAt}>{date.format(new Date(entry.savedAt))}</time>
        {entry.provider && <> · {entry.provider} at <bdi>{entry.host}</bdi></>}
      </div>
      {showFingerprint && <div className="personal-key-info">
        {entry.algorithm} · SHA-256<br /><code>{entry.fingerprint}</code>
      </div>}
    </>}
    {mode ? <form onSubmit={save}>
      {mode === "forget" ? <p>Forget this public key and its label in this browser?</p> : <>
        {!entry && <p>This browser will keep your label, the public key{source && ", its source host"} and the date for offline checks. Anyone using this browser profile can see saved keys.</p>}
        <label>Your label for this key
          <input type="text" value={label} autoComplete="off" spellCheck={false} autoFocus
            maxLength={labelLimit} onChange={event => setLabel(event.target.value)} />
        </label>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="personal-key-actions">
        <button type="submit">{mode === "forget" ? "Forget key" : entry ? "Save label" : "Save key"}</button>
        <button type="button" onClick={() => changeMode(null)}>Cancel</button>
      </div>
    </form> : <div className="personal-key-actions">
      {entry ? <>
        <button type="button" onClick={() => changeMode("edit")}>Rename</button>
        <button type="button" onClick={() => changeMode("forget")}>Forget</button>
      </> : <button type="button" onClick={() => changeMode("edit")}>Remember this signing key</button>}
    </div>}
  </div>;
}

export function RememberKey({ publicKey, source, savedOnly = false }) {
  const keys = useSyncExternalStore(subscribeRememberedKeys, rememberedKeys);
  let normalized;
  try { normalized = normalizeSigningKey(publicKey, "public"); } catch { return null; }
  const entry = keys.find(item => item.publicKey === normalized);
  if (!entry && savedOnly) return <p role="status">This key is no longer saved. Check the document again.</p>;
  return <KeyControls key={normalized + (entry?.savedAt ?? "") + (entry?.label ?? "")} entry={entry} publicKey={normalized} source={source} />;
}

function KeyList() {
  const keys = useSyncExternalStore(subscribeRememberedKeys, rememberedKeys);
  if (!keys.length) return <p>No signing keys saved in this browser.</p>;
  return <>
    <p>Your labels help recognize repeat signatures. They cannot establish a signer’s identity or authority. Clearing site data removes this list.</p>
    {keys.map(entry => <KeyControls key={entry.publicKey + entry.savedAt + entry.label} entry={entry} showFingerprint />)}
  </>;
}

export function RememberedKeys() {
  const [open, setOpen] = useState(false);
  return <div className="qred-about-details">
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Remembered signing keys</summary>
      {open && <KeyList />}
    </details>
  </div>;
}

import { useEffect, useRef, useState } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { localEvaluation } from "./localCrypto.js";

export function GenerateKey({ algorithm, busy, disabled, generate }) {
  const [enabled, setEnabled] = useState(false);
  const [started, setStarted] = useState(false);
  const hash = useRef(null);

  function clear() {
    hash.current?.destroy();
    hash.current = null;
    setStarted(false);
    setEnabled(false);
  }

  useEffect(() => {
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      hash.current?.destroy();
      hash.current = null;
    };
  }, []);

  useEffect(() => { if (disabled) clear(); }, [disabled]);

  function add(event) {
    if (!enabled || disabled || !event.isTrusted) return;
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    const keyboard = event.type === "click" && event.detail === 0;
    const x = keyboard ? 0 : event.clientX - left;
    const y = keyboard ? 0 : event.clientY - top;
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    if (!hash.current) {
      hash.current = sha256.create().update(new TextEncoder().encode("QRed movement v1 " + algorithm));
      setStarted(true);
    }
    const sample = new Uint8Array(12);
    const fields = new DataView(sample.buffer);
    fields.setUint32(0, Math.round(event.timeStamp * 1000));
    fields.setUint32(4, Math.round(x * 100));
    fields.setUint32(8, Math.round(y * 100));
    try { hash.current.update(sample); }
    finally { sample.fill(0); }
  }

  async function create() {
    if (enabled && !hash.current) return;
    const digest = hash.current?.digest();
    clear();
    try { await generate(digest); }
    finally { digest?.fill(0); }
  }

  return <>
    {!localEvaluation && <label className="seal-movement-toggle">
      <input type="checkbox" checked={enabled} disabled={disabled}
        onChange={event => event.target.checked ? setEnabled(true) : clear()} />
      Add movement (optional)
    </label>}
    {enabled && <>
      <small className="seal-key-help" id="movement-help">
        Drag, tap or press Space on the pad. QRed mixes this input into one new key on this device.
        Secure browser randomness is still required. Uncheck to discard.
      </small>
      <button type="button" className="seal-movement-pad" disabled={disabled}
        aria-label="Movement pad" aria-describedby="movement-help" onPointerDown={add}
        onPointerMove={event => { if (event.buttons & 1) add(event); }}
        onClick={event => { if (!event.detail) add(event); }}>
        <span role="status">{started ? "Input added · Keep going or generate" : "Drag or tap here"}</span>
      </button>
    </>}
    <button type="button" className="seal-secondary-action" onClick={create}
      disabled={disabled || (enabled && !started)}>
      {busy ? "Preparing keys..." : "Generate key pair"}
    </button>
  </>;
}

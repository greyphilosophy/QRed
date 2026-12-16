import { useEffect, useState, useSyncExternalStore } from "react";
import { decode as fromBase58 } from "base58-universal";
import { sha256 } from "#qred-verification";
import { bytesToHex, decodeBase64Url, utf8 } from "../byteCodec.js";
import { parseJson } from "../parseJson.js";
import { restricted } from "../restricted/profile.js";
import { ED25519 } from "../signatureProfile.js";
import { normalizeSigningKey, signingKeyAlgorithm } from "../signingKeys.js";
import { verifyAccreditation } from "./accreditation.js";
import { ed25519 } from "./assertionKeys.js";
import { P256 } from "./keyReference.js";
import { planLookup } from "./providers.js";

const storage = "qred.cheqd.accreditations.v1";
const changed = "qred-accreditations-changed";
const maxLength = 1024 * 1024;

function subscribe(listener) {
  function storageChange(event) {
    if (event.key === null || event.key === storage) listener();
  }
  window.addEventListener(changed, listener);
  window.addEventListener("storage", storageChange);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", storageChange);
  };
}

function read() {
  if (restricted) return null;
  try { return localStorage.getItem(storage); } catch { return null; }
}

function entries(raw) {
  if (!raw) return [];
  if (raw.length > maxLength) throw Error();
  const data = parseJson(utf8.encode(raw));
  if (!Array.isArray(data) || data.length > 64 || new Set(data.map(item => item.address)).size !== data.length) throw Error();
  return data;
}

async function restoreKey({ id, algorithm, publicKey }, grant) {
  const plan = planLookup(id);
  if (!plan?.keyId || plan.did !== grant.did || typeof publicKey !== "string") throw Error();
  if (algorithm === P256) {
    if (!/^z[1-9A-HJ-NP-Za-km-z]{48}$/.test(publicKey)) throw Error();
    const point = fromBase58(publicKey.slice(1));
    if (point[0] !== 128 || point[1] !== 36 || ![2, 3].includes(point[2])) throw Error();
    await crypto.subtle.importKey("raw", point.slice(2), { name: "ECDSA", namedCurve: P256 }, false, ["verify"]);
  } else {
    if (publicKey.length > 2700 || signingKeyAlgorithm(publicKey) !== algorithm ||
        normalizeSigningKey(publicKey, "public") !== publicKey) throw Error();
    if (algorithm === ED25519) ed25519(decodeBase64Url(publicKey));
  }
  return { id, algorithm, publicKey, savedAt: grant.checkedAt };
}

// Local consistency check only. The accreditor signs the subject DID and scope.
async function checksum({ address, jwt, id, publicKey, checkedAt, label, keys }) {
  const copy = JSON.stringify([address, jwt, id, publicKey, checkedAt, label, keys]);
  return bytesToHex(await sha256(utf8.encode(copy)));
}

async function restore(entry) {
  const { address, jwt, id, publicKey, checkedAt, label, keys } = entry;
  if (!Number.isSafeInteger(checkedAt) || checkedAt > Date.now() || !Array.isArray(keys) ||
      !keys.length || keys.length > 64 || typeof label !== "string" || !label.trim() ||
      label.length > 64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(label)) throw Error();
  const grant = await verifyAccreditation(address, jwt, [{ id, publicKey, algorithm: ED25519 }]);
  if (checkedAt < grant.from || checkedAt >= grant.until || new Set(keys.map(key => key.id)).size !== keys.length) throw Error();
  if (entry.checksum !== await checksum(entry)) throw Error();
  const verified = { ...grant, checkedAt, label };
  return { ...verified, keys: await Promise.all(keys.map(key => restoreKey(key, verified))) };
}

let previous, pending;
function verified(raw) {
  if (previous !== raw) {
    previous = raw;
    pending = Promise.resolve().then(async () => {
      const items = entries(raw);
      const results = await Promise.allSettled(items.map(restore));
      const grants = results.filter(item => item.status === "fulfilled").map(item => item.value);
      return { raw, grants, damaged: grants.length !== items.length };
    }).catch(() => ({ raw, grants: [], damaged: true }));
  }
  return pending;
}

const empty = () => null;

export function useAccreditations(enabled = true) {
  const raw = useSyncExternalStore(subscribe, enabled ? read : empty);
  const [result, setResult] = useState(null);
  useEffect(() => {
    let current = true;
    if (raw) verified(raw).then(value => { if (current) setResult(value); });
    return () => { current = false; };
  }, [raw]);
  return raw && result?.raw === raw ? result : { raw, grants: [], loading: !!raw };
}

function write(raw, next) {
  const json = JSON.stringify(next);
  if (restricted || read() !== raw || json.length > maxLength || next.length > 64) throw Error();
  if (next.length) localStorage.setItem(storage, json);
  else localStorage.removeItem(storage);
  previous = pending = undefined;
  window.dispatchEvent(new Event(changed));
}

export async function saveAccreditation(raw, grant, label, keys, signal) {
  const { address, jwt, id, publicKey, checkedAt } = grant;
  const entry = { address, jwt, id, publicKey, checkedAt, label, keys };
  entry.checksum = await checksum(entry);
  const incoming = await restore(entry);
  const saved = await verified(raw);
  if (saved.damaged || Date.now() >= incoming.until) throw Error();
  for (const item of saved.grants) {
    if (item.authority === incoming.authority && item.publicKey !== publicKey) throw Error();
    if (item.address !== address) continue;
    if (item.did !== incoming.did || item.from > incoming.from || item.checkedAt > checkedAt ||
        (item.from === incoming.from && item.jwt !== jwt)) throw Error();
  }
  signal.throwIfAborted();
  write(raw, [entry, ...entries(raw).filter(item => item.address !== address)]);
}

export function forgetAccreditation(raw, address) {
  write(raw, address ? entries(raw).filter(item => item.address !== address) : []);
}

export function savedIssuerKeys(grants, plan) {
  const keys = new Map();
  for (const grant of grants) {
    if (grant.did !== plan?.did) continue;
    for (const key of grant.keys) {
      if (plan.keyId && plan.keyId !== key.id) continue;
      if (keys.has(key.id) && keys.get(key.id).publicKey !== key.publicKey) return [];
      keys.set(key.id, key);
    }
  }
  return [...keys.values()];
}

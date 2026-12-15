import { restricted } from "../restricted/profile.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8 } from "../byteCodec.js";
import { ed25519 } from "../external/assertionKeys.js";
import { sealKeyReference } from "../external/keyReference.js";
import { parseJson } from "../parseJson.js";
import { domainName } from "../registry/identifiers.js";
import { ED25519 } from "../signatureProfile.js";
import { decodeSigningKey, normalizeSigningKey, signingKeyAlgorithm } from "../signingKeys.js";

const storageKey = "qred.remembered-keys.v1";
const fields = ["publicKey", "label", "savedAt", "provider", "host"];
const keyLimit = 64;
export const labelLimit = 64;
const listeners = new Set();
const hosts = new Map([["GitHub", "api.github.com"], ["GitLab", "gitlab.com"], ["cheqd", "resolver.cheqd.net"]]);
let previous, snapshot = Object.freeze([]);

export function validLabel(value) {
  return typeof value === "string" && value.length > 0 && value.length <= labelLimit &&
    value === value.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
}

function validSource(provider, host) {
  if (provider === null) return host === null;
  if (provider === "did:web") return domainName(host);
  return hosts.has(provider) && hosts.get(provider) === host;
}

function checkEntry(entry) {
  const { publicKey, label, savedAt, provider, host } = entry;
  if (Object.keys(entry).length !== fields.length || !validLabel(label) || !validSource(provider, host) ||
      typeof savedAt !== "string" || new Date(savedAt).toISOString() !== savedAt ||
      typeof publicKey !== "string" || publicKey.length > 2700 ||
      normalizeSigningKey(publicKey, "public") !== publicKey) return null;
  const algorithm = signingKeyAlgorithm(publicKey);
  const bytes = decodeSigningKey(publicKey, "public");
  if (algorithm === ED25519) ed25519(bytes);
  const fingerprint = bytesToHex(sha256(bytes));
  return Object.freeze({ publicKey, label, savedAt, provider, host, algorithm, fingerprint });
}

function readEntries(raw) {
  if (!raw) return [];
  const values = parseJson(utf8.encode(raw));
  if (!Array.isArray(values) || values.length > keyLimit) return [];
  const keys = new Map();
  for (const value of values) {
    try {
      const entry = checkEntry(value);
      if (entry) keys.set(entry.publicKey, keys.has(entry.publicKey) ? null : entry);
    } catch { /* Ignore invalid records. */ }
  }
  return [...keys.values()].filter(Boolean);
}

export function rememberedKeys() {
  if (restricted) return snapshot;
  let raw = null;
  try { raw = localStorage.getItem(storageKey); } catch { /* Storage unavailable. */ }
  if (raw?.length > 256 * 1024) raw = null;
  if (raw !== previous) {
    previous = raw;
    try { snapshot = Object.freeze(readEntries(raw)); }
    catch { snapshot = Object.freeze([]); }
  }
  return snapshot;
}

export function rememberedKey(publicKey) {
  return rememberedKeys().find(entry => entry.publicKey === publicKey) ?? null;
}

export function rememberedKeyFor(page) {
  const reference = sealKeyReference(page);
  if (!reference) return null;
  const matches = rememberedKeys().filter(entry => entry.algorithm === reference.algorithm &&
    entry.fingerprint.slice(0, 16) === reference.fingerprint);
  return matches.length === 1 ? matches[0] : null;
}

function notify() {
  for (const listener of listeners) listener();
}

function changed(event) {
  if (event.key === null || event.key === storageKey) notify();
}

export function subscribeRememberedKeys(listener) {
  if (!listeners.size) window.addEventListener("storage", changed);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", changed);
  };
}

function write(entries) {
  if (localStorage.getItem(storageKey) !== previous) throw Error("Could not refresh saved keys");
  if (entries.length) localStorage.setItem(storageKey, JSON.stringify(entries, fields));
  else localStorage.removeItem(storageKey);
  notify();
}

export function rememberKey(publicKey, label, source) {
  const entries = rememberedKeys();
  if (entries.length >= keyLimit) return "Your list is full. Forget a key to make space.";
  if (entries.some(entry => entry.publicKey === publicKey)) return "This key is already saved.";
  const entry = checkEntry({ publicKey, label, savedAt: new Date().toISOString(),
    provider: source?.provider ?? null, host: source?.host ?? null });
  if (!entry) return "This key could not be saved.";
  write([entry, ...entries]);
}

export function editRememberedKey(entry, label) {
  const entries = rememberedKeys();
  if (!entries.includes(entry)) return "This entry has changed. Check your list and try again.";
  if (label === null) write(entries.filter(item => item !== entry));
  else if (validLabel(label)) write(entries.map(item => item === entry ? { ...item, label } : item));
  else return "Enter a valid label.";
}

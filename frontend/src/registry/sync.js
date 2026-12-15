import { decodeJwt } from "jose";
import { bytesToHex, sha256, utf8 } from "../byteCodec.js";
import { localEvaluation } from "../localCrypto.js";
import { authenticateRelease, releaseBody } from "../restricted/registry.js";
import { moduleFailed } from "../restricted/failure.js";
import { profile } from "../restricted/profile.js";
import registryKey from "../restricted/registry-key.json" with { type: "json" };
import proof from "../restricted/registry-signature.json" with { type: "json" };
import { registryConfig } from "./config.js";
import { confirmPublication, HOUR, registryClock } from "./clock.js";
import { authenticateRegistry, freshness, MAX_BYTES } from "./protocol.js";
import { LIST_PATH, readBounded } from "./transport.js";

const requestOptions = {
  mode: "same-origin", redirect: "error", cache: "no-store",
  credentials: "omit", referrerPolicy: "no-referrer",
};
const cacheKey = "qred.registry.v1." + registryConfig?.authority;
const checkKey = "qred.registry.lastCheck.v1." + registryConfig?.authority;
const listeners = new Set();
const lastChecks = new WeakMap();

export function getLastRegistryCheck(list) {
  const time = lastChecks.get(list);
  return Number.isSafeInteger(time) && time >= Date.parse(list.issuedAt) && time <= Date.now() ? time : null;
}

function rememberCheck(list, hash, time) {
  lastChecks.set(list, time);
  try {
    localStorage.setItem(checkKey, JSON.stringify({ hash, time }));
  } catch { /* The signed list remains usable without display metadata. */ }
}

function restoreCheck(list, hash) {
  try {
    const saved = JSON.parse(localStorage.getItem(checkKey));
    if (saved?.hash === hash) lastChecks.set(list, saved.time);
  } catch { /* Missing check history. */ }
}

let snapshot = null, published = null, pending = null;

let restrictedList = null;
let releaseStatus = Object.freeze({ state: "unprovisioned" });

export async function loadRestrictedRegistry() {
  if (profile !== "restricted" && profile !== "verify") throw new Error("Restricted session required");
  if (registryKey.publicKey === null && proof.signature === null) return;
  try {
    const { list, payloadSHA256 } = await authenticateRelease(releaseBody, registryKey, proof.signature);
    restrictedList = freeze(list);
    releaseStatus = Object.freeze({ state: "verified", version: list.version, issuedAt: list.issuedAt,
      issuerCount: list.issuers.length, payloadSHA256, publicKey: registryKey.publicKey });
  } catch (error) {
    restrictedList = null;
    releaseStatus = Object.freeze({ state: "rejected" });
    if (moduleFailed()) throw error;
  }
}

export function getRegistrySnapshot() {
  if (localEvaluation) return restrictedList && !moduleFailed() &&
    ["stale", "current"].includes(freshness(restrictedList)) ? restrictedList : null;
  return pending ? null : snapshot;
}

export function restrictedRegistryStatus() {
  return releaseStatus.state === "verified"
    ? { ...releaseStatus, freshness: freshness(restrictedList), available: !!getRegistrySnapshot() }
    : releaseStatus;
}

export function subscribeRegistry(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function advances(previous, next) {
  return !previous || (next.version > previous.version && (next.schema ?? 1) >= (previous.schema ?? 1) &&
    Date.parse(next.issuedAt) >= Date.parse(previous.issuedAt));
}

async function checkpoint(next, token) {
  const { version, issuedAt } = next;
  const hash = bytesToHex(await sha256(utf8.encode(token.slice(0, token.lastIndexOf(".")))));
  return { version, issuedAt, hash, schema: next.schema };
}

function permits(floor, next) {
  return advances(floor, next) || (floor.version === next.version && floor.hash === next.hash);
}

function withhold(floor) {
  if (!advances(snapshot, floor) || !advances(pending, floor)) return;
  pending = floor;
  for (const listener of listeners) listener();
}

function publish(next, stamp) {
  const rechecked = next.schema === 1 && published?.hash === stamp.hash &&
    getLastRegistryCheck(next) > getLastRegistryCheck(snapshot);
  if (!permits(pending, stamp) || (!advances(snapshot, next) && !rechecked)) return;
  published = stamp;
  pending = null;
  snapshot = freeze(next);
  for (const listener of listeners) listener();
}

function readCache() {
  const raw = localStorage.getItem(cacheKey);
  if (raw === null) return null;
  const entry = JSON.parse(raw);
  if (entry.pending) {
    const { version, issuedAt, hash } = entry.pending;
    if (!Number.isSafeInteger(version) || version < 1 || !Number.isFinite(Date.parse(issuedAt)) ||
        !/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid registry checkpoint");
    if (!entry.token) return entry;
  }
  if (!Number.isSafeInteger(entry.version) || entry.version < 1 || !Number.isFinite(Date.parse(entry.issuedAt)) ||
      typeof entry.token !== "string" || entry.token.length > MAX_BYTES) throw new Error("Invalid registry cache");
  // The persisted version floor survives a change of pinned signers.
  // These unverified claims can only veto a write.
  const { version, issuedAt, schema } = decodeJwt(entry.token);
  if (entry.version !== version || entry.issuedAt !== issuedAt) throw new Error("Inconsistent registry cache");
  return { ...entry, schema };
}

function sameSignedBytes(left, right) {
  return left.slice(0, left.lastIndexOf(".")) === right.slice(0, right.lastIndexOf("."));
}

export function startRegistrySync() {
  if (localEvaluation || !registryConfig) return () => {};
  let stopped = false, controller;

  async function restore() {
    try {
      const entry = readCache();
      if (!entry) return;
      if (entry.pending) return withhold(entry.pending);
      const next = await authenticateRegistry(entry.token, registryConfig);
      const stamp = await checkpoint(next, entry.token);
      const latest = readCache();
      if (!stopped && !latest?.pending && latest?.token === entry.token) {
        restoreCheck(next, stamp.hash);
        publish(next, stamp);
      }
    } catch { /* No authenticated cache available. */ }
  }

  async function checkPublication(next, stamp, bytes, token, signal) {
    if (next.schema < 2 || pending || published?.hash !== stamp.hash) return;
    const checked = { ...next };
    await confirmPublication(checked, bytes, { ...requestOptions, signal });
    const { checkedAt } = registryClock(checked);
    if (signal.aborted || pending || published?.hash !== stamp.hash || !checkedAt) return;
    const latest = readCache();
    if (latest?.pending || latest?.token !== token) return restore();
    rememberCheck(checked, stamp.hash, checkedAt);
    snapshot = freeze(checked);
    for (const listener of listeners) listener();
  }

  async function refresh() {
    if (stopped || controller) return;
    controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 12_000);
    let verified;
    try {
      if (!navigator.locks || navigator.onLine === false) return;
      const response = await fetch(LIST_PATH, { ...requestOptions, signal });
      const bytes = await readBounded(response, MAX_BYTES);
      const token = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      const next = await authenticateRegistry(token, registryConfig);
      const stamp = await checkpoint(next, token);
      const eligible = () => (advances(snapshot, next) || published?.hash === stamp.hash) &&
        ["current", "stale"].includes(freshness(next));
      if (!eligible()) return;
      verified = stamp;
      const saved = await navigator.locks.request(cacheKey, { signal }, () => {
        signal.throwIfAborted();
        if (!eligible()) return;
        const previous = readCache();
        if (previous?.pending) withhold(previous.pending);
        if (!permits(pending, stamp) || !permits(previous?.pending, stamp)) return;
        if (previous?.token && !advances(previous, next) && !sameSignedBytes(previous.token, token)) return;
        const { version, issuedAt } = next;
        if (previous?.token !== token || previous?.pending) {
          try {
            // Reserve space for a small checkpoint beside the prior signed copy on quota exhaustion.
            localStorage.setItem(cacheKey, JSON.stringify({ version, issuedAt, token }) + " ".repeat(192));
          } catch {
            withhold(stamp);
            const prior = previous?.token ? { token: previous.token, version: previous.version, issuedAt: previous.issuedAt } : {};
            localStorage.setItem(cacheKey, JSON.stringify({ ...prior, pending: stamp }));
            return;
          }
        }
        if (next.schema === 1) rememberCheck(next, stamp.hash, Date.now());
        publish(next, stamp);
        return true;
      });
      if (saved) await checkPublication(next, stamp, bytes, token, signal);
    } catch {
      if (!stopped && verified) withhold(verified);
    } finally {
      clearTimeout(timer);
      controller = null;
    }
  }

  function onStorage(event) {
    if (event.key === cacheKey) void restore();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", restore);
  void restore().then(refresh);
  const interval = setInterval(refresh, HOUR);
  return () => {
    stopped = true;
    controller?.abort();
    clearInterval(interval);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", restore);
  };
}

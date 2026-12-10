import { decodeJwt } from "jose";
import { bytesToHex, sha256, utf8 } from "../byteCodec.js";
import { registryConfig } from "./config.js";
import { authenticateRegistry, freshness, MAX_BYTES } from "./protocol.js";

const HOUR = 60 * 60 * 1000;
const listeners = new Set();
let snapshot = null, pending = null;

export function getRegistrySnapshot() {
  return pending ? null : snapshot;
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
  return !previous || (next.version > previous.version &&
    Date.parse(next.issuedAt) >= Date.parse(previous.issuedAt));
}

async function checkpoint(next, token) {
  const { version, issuedAt } = next;
  const hash = bytesToHex(await sha256(utf8.encode(token.slice(0, token.lastIndexOf(".")))));
  return { version, issuedAt, hash };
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
  if (!advances(snapshot, next) || !permits(pending, stamp)) return;
  pending = null;
  snapshot = freeze(next);
  for (const listener of listeners) listener();
}

async function download(signal) {
  const response = await fetch("/registry/issuers.jws", {
    signal, mode: "same-origin", redirect: "error", cache: "no-store",
    credentials: "omit", referrerPolicy: "no-referrer",
  });
  if (response.status !== 200 || response.redirected || Number(response.headers.get("Content-Length")) > MAX_BYTES) {
    response.body?.cancel().catch(() => {});
    throw new Error("Registry download failed");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error("Oversized registry");
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally { reader.releaseLock(); }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
}

function readCache(key) {
  const raw = localStorage.getItem(key);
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
  const { version, issuedAt } = decodeJwt(entry.token);
  if (entry.version !== version || entry.issuedAt !== issuedAt) throw new Error("Inconsistent registry cache");
  return entry;
}

function sameSignedBytes(left, right) {
  return left.slice(0, left.lastIndexOf(".")) === right.slice(0, right.lastIndexOf("."));
}

export function startRegistrySync() {
  if (!registryConfig) return () => {};
  const key = "qred.registry.v1." + registryConfig.authority;
  let stopped = false, controller;

  async function restore() {
    try {
      const entry = readCache(key);
      if (!entry) return;
      if (entry.pending) return withhold(entry.pending);
      const next = await authenticateRegistry(entry.token, registryConfig);
      const stamp = await checkpoint(next, entry.token);
      const latest = readCache(key);
      if (!stopped && !latest?.pending && latest?.token === entry.token) publish(next, stamp);
    } catch { /* No authenticated cache available. */ }
  }

  async function refresh() {
    if (stopped || controller) return;
    controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 12_000);
    let verified;
    try {
      if (!navigator.locks || navigator.onLine === false) return;
      const token = await download(signal);
      const next = await authenticateRegistry(token, registryConfig);
      if (!advances(snapshot, next) || !["current", "stale"].includes(freshness(next))) return;
      const stamp = await checkpoint(next, token);
      verified = stamp;
      await navigator.locks.request(key, { signal }, () => {
        signal.throwIfAborted();
        if (!advances(snapshot, next) || !["current", "stale"].includes(freshness(next))) return;
        const previous = readCache(key);
        if (previous?.pending) withhold(previous.pending);
        if (!permits(pending, stamp) || !permits(previous?.pending, stamp)) return;
        if (previous?.token && !advances(previous, next) && !sameSignedBytes(previous.token, token)) return;
        const { version, issuedAt } = next;
        if (previous?.token !== token || previous?.pending) {
          try {
            // Reserve space for a small checkpoint beside the prior signed copy on quota exhaustion.
            localStorage.setItem(key, JSON.stringify({ version, issuedAt, token }) + " ".repeat(160));
          } catch {
            withhold(stamp);
            localStorage.setItem(key, JSON.stringify({ ...previous, pending: stamp }));
            return;
          }
        }
        publish(next, stamp);
      });
    } catch {
      if (!stopped && verified) withhold(verified);
    } finally {
      clearTimeout(timer);
      controller = null;
    }
  }

  function onStorage(event) {
    if (event.key === key) void restore();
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

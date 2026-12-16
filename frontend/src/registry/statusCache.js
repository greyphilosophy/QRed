import { parseJson } from "../parseJson.js";
import { utf8 } from "../byteCodec.js";
import { restricted } from "../restricted/profile.js";
import { HOUR } from "./clock.js";
import { readBounded } from "./transport.js";
import mirrors from "./statusMirrors.json" with { type: "json" };

export const listLimit = 256 * 1024;
const cacheLimit = 2 * 1024 * 1024;
const storage = "qred.w3c.status.v1";
const changed = "qred-status-lists-changed";
const empty = { lists: [] };

export function subscribeStatus(listener) {
  function onStorage(event) {
    if (event.key === null || event.key === storage) listener();
  }
  window.addEventListener(changed, listener);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", listener);
  };
}

export function readStatusCache() {
  if (restricted) return null;
  try { return localStorage.getItem(storage); } catch { return null; }
}

async function restore(raw) {
  if (raw.length > cacheLimit) throw Error();
  const data = parseJson(utf8.encode(raw));
  if (!Array.isArray(data) || data.length > 32) throw Error();
  const { authenticateStatusList } = await import("../vc/statusList.js");
  const lists = [];
  for (const { credential, publicKeyMultibase, withheldAt } of data) {
    if (utf8.encode(JSON.stringify(credential)).length > listLimit) throw Error();
    const list = await authenticateStatusList(credential, publicKeyMultibase);
    if (lists.some(other => other.identity === list.identity)) throw Error();
    if (withheldAt !== undefined) {
      if (!Number.isSafeInteger(withheldAt) || withheldAt <= list.issued) throw Error();
      list.withheldAt = withheldAt;
    }
    lists.push(list);
  }
  return { lists };
}

let lastRaw, pending;
export function verifiedStatusCache(raw = readStatusCache()) {
  if (raw === null) return Promise.resolve(empty);
  if (lastRaw !== raw) {
    lastRaw = raw;
    pending = restore(raw).catch(() => ({ lists: [], damaged: true }));
  }
  return pending;
}

function write(lists) {
  if (!lists.length) localStorage.removeItem(storage);
  else {
    const json = JSON.stringify(lists.map(({ credential, publicKeyMultibase, withheldAt }) =>
      ({ credential, publicKeyMultibase, withheldAt })));
    const reserve = 48 * lists.filter(list => !list.withheldAt).length;
    if (json.length + reserve > cacheLimit || lists.length > 32) throw Error();
    localStorage.setItem(storage, json + " ".repeat(reserve));
  }
  window.dispatchEvent(new Event(changed));
}

async function update(change) {
  if (restricted || !navigator.locks) throw Error();
  return navigator.locks.request(storage, async () => {
    const raw = localStorage.getItem(storage);
    const saved = await verifiedStatusCache(raw);
    if (raw !== localStorage.getItem(storage)) throw Error();
    change(saved);
  });
}

export async function saveStatusList(bytes, mirror, signal) {
  signal?.throwIfAborted();
  if (restricted || bytes.length > listLimit) throw Error();
  const { authenticateStatusList, checkUpdate } = await import("../vc/statusList.js");
  const data = parseJson(bytes);
  const wrapped = !mirror && Object.hasOwn(data, "credential");
  const list = await authenticateStatusList(wrapped ? data.credential : data,
    wrapped ? data.publicKeyMultibase : mirror?.publicKeyMultibase);
  if (mirror && (list.issuer !== mirror.issuer || list.id !== mirror.id ||
      list.publicKeyMultibase !== mirror.publicKeyMultibase || list.purposes.join() !== mirror.purpose)) throw Error();
  await update(({ lists, damaged }) => {
    signal?.throwIfAborted();
    if (damaged) throw Error();
    const previous = lists.find(other => other.identity === list.identity);
    checkUpdate(previous, list, Date.now());
    if (previous?.issued === list.issued) return;
    try {
      write([list, ...lists.filter(other => other !== previous)]);
    } catch (error) {
      if (previous) write(lists.map(item => item === previous ? { ...item, withheldAt: list.issued } : item));
      throw error;
    }
  });
}

export function forgetStatusList(identity) {
  return update(({ lists }) => write(identity ? lists.filter(list => list.identity !== identity) : []));
}

export function startStatusSync(sources = mirrors) {
  if (restricted || !sources.length) return () => {};
  let controller;
  async function sync() {
    if (controller || !navigator.locks || navigator.onLine === false) return;
    controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      for (const source of sources) {
        if (signal.aborted) break;
        if (!/^\/registry\/status\/[A-Za-z0-9_-]+\.json$/.test(source.path)) continue;
        try {
          const response = await fetch(source.path, { mode: "same-origin", cache: "no-store", redirect: "error",
            credentials: "omit", referrerPolicy: "no-referrer", signal });
          const bytes = await readBounded(response, listLimit);
          signal.throwIfAborted();
          await saveStatusList(bytes, source);
        } catch { /* Keep the previous signed snapshot and its original deadline. */ }
      }
    } finally {
      clearTimeout(timer);
      controller = null;
    }
  }
  void sync();
  const interval = setInterval(sync, HOUR);
  return () => { clearInterval(interval); controller?.abort(); };
}

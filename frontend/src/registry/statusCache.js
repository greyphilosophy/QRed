import { parseJson } from "../parseJson.js";
import { utf8 } from "../byteCodec.js";
import { restricted } from "../restricted/profile.js";
import { HOUR } from "./clock.js";
import { readBounded } from "./transport.js";
import mirrors from "./statusMirrors.json" with { type: "json" };
import { checkSource, listLimit, validPath } from "./statusSources.js";

export { listLimit };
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
  for (const { credential, publicKeyMultibase, savedAt, withheldAt } of data) {
    if (utf8.encode(JSON.stringify(credential)).length > listLimit) throw Error();
    const list = await authenticateStatusList(credential, publicKeyMultibase);
    if (lists.some(other => other.identity === list.identity)) throw Error();
    if (Number.isSafeInteger(savedAt) && savedAt > 0 && savedAt <= 8640000000000000) list.savedAt = savedAt;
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
    const json = JSON.stringify(lists.map(({ credential, publicKeyMultibase, savedAt, withheldAt }) =>
      ({ credential, publicKeyMultibase, savedAt, withheldAt })));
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
  if (mirror) checkSource(list, mirror);
  await update(({ lists, damaged }) => {
    signal?.throwIfAborted();
    if (damaged) throw Error();
    const previous = lists.find(other => other.identity === list.identity);
    list.savedAt = Date.now();
    checkUpdate(previous, list, list.savedAt);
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

const pacific = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric",
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function statusDay(now) {
  const { year, month, day, hour, minute } = Object.fromEntries(pacific.formatToParts(now).map(p => [p.type, Number(p.value)]));
  return new Date(Date.UTC(year, month - 1, day, hour - 4, minute - 20)).toISOString().slice(0, 10);
}

export async function refreshStatusLists(sources = mirrors, signal, updated = new Map()) {
  if (restricted || !navigator.locks || navigator.onLine === false) return 0;
  let saved = 0;
  for (const source of sources) {
    if (signal?.aborted) break;
    if (!validPath(source.path)) continue;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 12000);
    signal?.addEventListener("abort", cancel);
    try {
      const response = await fetch(source.path, { mode: "same-origin", cache: "no-store", redirect: "error",
        credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal });
      const bytes = await readBounded(response, listLimit);
      await saveStatusList(bytes, source, controller.signal);
      saved++;
      const published = Number(response.headers.get("X-QRed-Updated"));
      if (source.publish && published > 0 && published <= Date.now()) updated.set(source, statusDay(published));
    } catch { /* Keep the previous signed snapshot and its original deadline. */ }
    finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }
  return saved;
}

export function startStatusSync(sources = mirrors) {
  if (restricted || !sources.length) return () => {};
  const updated = new Map();
  const controller = new AbortController();
  let syncing = false;
  let missed = false;
  async function sync() {
    if (syncing) return;
    missed = navigator.onLine === false;
    if (missed) return;
    syncing = true;
    try {
      const today = statusDay(Date.now());
      await refreshStatusLists(sources.filter(source => updated.get(source) !== today), controller.signal, updated);
    } finally { syncing = false; }
  }
  function reconnect() {
    if (missed) void sync();
  }
  void sync();
  const interval = setInterval(sync, HOUR);
  window.addEventListener("online", reconnect);
  return () => {
    clearInterval(interval);
    window.removeEventListener("online", reconnect);
    controller.abort();
  };
}

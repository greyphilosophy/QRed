import { caBases, caIssuer, caKey, caListId } from "../vc/california.js";
import { readBounded } from "./transport.js";
import { listLimit, saveStatusList } from "./statusCache.js";
import { restricted } from "../restricted/profile.js";

export const californiaSources = [39].map(partition => ({
  id: caListId(caBases[0], partition), issuer: caIssuer, publicKeyMultibase: caKey, purpose: "revocation",
}));

export async function downloadCalifornia(source, signal) {
  if (!californiaSources.includes(source)) throw Error();
  const response = await fetch(source.id, { mode: "cors", credentials: "omit", cache: "no-store",
    redirect: "error", referrerPolicy: "no-referrer", signal });
  const directives = response.headers.get("cache-control")?.toLowerCase().split(",").map(value => value.trim());
  if (!directives?.includes("public") || !directives.some(item => /^max-age=[1-9]\d*$/.test(item)) ||
      directives.some(item => /^(private|no-store|no-cache)\b/.test(item))) {
    await response.body?.cancel();
    throw Error("California DMV did not allow caching");
  }
  return readBounded(response, listLimit);
}

const setting = "qred.dmv.ca.daily.v1";
const changed = "qred-california-preference";
const pacific = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric",
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function californiaDay(now) {
  const { year, month, day, hour, minute } = Object.fromEntries(pacific.formatToParts(now).map(p => [p.type, Number(p.value)]));
  return new Date(Date.UTC(year, month - 1, day, hour - 4, minute - 20)).toISOString().slice(0, 10);
}

export function californiaPreference() {
  if (restricted) return "";
  try { return localStorage.getItem(setting) ?? ""; } catch { return ""; }
}

export function subscribeCalifornia(notify) {
  function storage(event) {
    if (!event.key || event.key === setting) notify();
  }
  window.addEventListener(changed, notify);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener("storage", storage);
  };
}

function savePreference(value) {
  if (value) localStorage.setItem(setting, value);
  else localStorage.removeItem(setting);
  window.dispatchEvent(new Event(changed));
}

export function setCaliforniaUpdates(enabled) {
  if (restricted || (enabled && !navigator.locks)) throw Error();
  savePreference(enabled ? "enabled" : "");
}

export async function refreshCalifornia(manual = false) {
  if (!californiaPreference() || !navigator.locks || navigator.onLine === false) return;
  await navigator.locks.request(setting, async () => {
    const slot = californiaDay(Date.now());
    const preference = californiaPreference();
    if (!preference || (!manual && (preference === slot + " saved" || preference === slot + " failed"))) return;
    const pending = slot + " checking";
    savePreference(pending);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const unsubscribe = subscribeCalifornia(() => {
      if (californiaPreference() !== pending) controller.abort();
    });
    let success = true;
    try {
      for (const source of californiaSources) {
        try {
          const bytes = await downloadCalifornia(source, controller.signal);
          await saveStatusList(bytes, source, controller.signal);
        } catch { success = false; }
        if (controller.signal.aborted) break;
      }
    } finally {
      clearTimeout(timer);
      unsubscribe();
      if (californiaPreference() === pending) savePreference(slot + (success ? " saved" : " failed"));
    }
  });
}

export function startCaliforniaUpdates() {
  if (restricted) return () => {};
  let timer;
  function schedule() {
    clearTimeout(timer);
    const value = californiaPreference();
    if (!value) return;
    if (!value.startsWith(californiaDay(Date.now()))) {
      void refreshCalifornia().catch(() => {});
    }
    timer = setTimeout(schedule, 60000 - Date.now() % 60000);
  }
  const unsubscribe = subscribeCalifornia(schedule);
  for (const event of ["online", "pageshow"]) window.addEventListener(event, schedule);
  if (californiaPreference().endsWith(" checking")) void refreshCalifornia().catch(() => {});
  schedule();
  return () => {
    clearTimeout(timer);
    unsubscribe();
    for (const event of ["online", "pageshow"]) window.removeEventListener(event, schedule);
  };
}

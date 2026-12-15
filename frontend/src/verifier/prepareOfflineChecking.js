import { profile, restricted, verificationOnly } from "../restricted/profile.js";
import { assets, checkBytes } from "../restricted/assets.js";
import { loadPdfTools } from "../pdf/loadPdfTools.js";
import { version as pdfVersion } from "pdfjs-dist/package.json";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import photoWorkerUrl from "../qr/photoScan.worker.js?worker&url";

const MAX_ASSETS = 256, MAX_BYTES = 16 * 1024 * 1024, MAX_MANIFEST_BYTES = 64 * 1024;
const assetPath = /^(?:cmaps\/[A-Za-z0-9_-]+\.bcmap|standard_fonts\/[A-Za-z0-9_-]+\.(?:pfb|ttf)|wasm\/[A-Za-z0-9_-]+\.(?:js|wasm))$/;
const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  byte => byte.toString(16).padStart(2, "0")).join("");

async function discardCached(url) {
  // The only callers use fixed worker/manifest URLs or the checked public list.
  // Keep all other application storage and cached resources intact.
  for (const name of await caches.keys()) if (/^qred-v\d+$/.test(name)) {
    await (await caches.open(name)).delete(url);
  }
}

async function boundedBody(response, limit) {
  if (Number(response.headers.get("content-length")) > limit) {
    response.body?.cancel().catch(() => {}); throw new Error("Offline checking resource exceeds its size limit.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty offline checking resource.");
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) { reader.cancel().catch(() => {}); throw new Error("Offline checking resource exceeds its size limit."); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!length) throw new Error("Empty offline checking resource.");
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes.buffer;
}

async function confirmCached(url, bytes, signal) {
  // An older, still-controlling service worker may return before cache.put
  // finishes. Check the persisted public bytes as well as the fetch response.
  const expected = new Uint8Array(bytes);
  const deadline = performance.now() + 1000;
  while (true) {
    signal.throwIfAborted();
    const cached = await caches.match(url);
    if (cached) {
      const stored = new Uint8Array(await boundedBody(cached, expected.length));
      if (stored.length !== expected.length || stored.some((value, index) => value !== expected[index])) {
        throw new Error("An offline checking resource could not be cached correctly.");
      }
      return;
    }
    if (performance.now() >= deadline) throw new Error("Offline checking resources could not be saved in this browser.");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function publicBytes(url, signal, limit) {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || response.redirected || response.headers.get("content-type")?.includes("text/html")) {
      response.body?.cancel().catch(() => {});
      throw new Error("Checking code could not be prepared. Reconnect and try again.");
    }
    const bytes = await boundedBody(response, limit);
    await confirmCached(url, bytes, signal);
    return bytes;
  } catch (error) {
    if (!signal.aborted) await discardCached(url);
    throw error;
  }
}

async function preparePdfSupport(signal) {
  const base = `${import.meta.env.BASE_URL}pdfjs/${pdfVersion}/`;
  let files;
  try {
    const manifest = JSON.parse(new TextDecoder().decode(await publicBytes(`${base}offline.json`, signal, MAX_MANIFEST_BYTES)));
    files = manifest?.files;
    const paths = new Set();
    let total = 0;
    if (manifest?.version !== pdfVersion || !Array.isArray(files) || !files.length || files.length > MAX_ASSETS) {
      throw new Error("Invalid offline PDF resource list.");
    }
    for (const file of files) {
      if (!file || !assetPath.test(file.path) || paths.has(file.path) ||
          !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) {
        throw new Error("Invalid offline PDF resource list.");
      }
      paths.add(file.path); total += file.bytes;
    }
    if (total > MAX_BYTES) throw new Error("Offline PDF resources exceed the preparation limit.");
  } catch (error) {
    if (!signal.aborted) await discardCached(`${base}offline.json`);
    throw error;
  }
  await prepareFiles(files, signal, async file => {
    const bytes = await publicBytes(base + file.path, signal, file.bytes);
    if (bytes.byteLength !== file.bytes || await sha256(bytes) !== file.sha256) {
      await discardCached(base + file.path);
      throw new Error("An offline PDF resource is incomplete. Reconnect and try again.");
    }
  });
}

async function prepareFiles(files, signal, prepare) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    while (next < files.length) {
      signal.throwIfAborted();
      await prepare(files[next++]);
    }
  }));
}

async function cacheAppManifest(cache, signal) {
  const url = "/manifest.json";
  const response = await fetch(url, { signal, cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
  if (!response.ok) return;
  const bytes = await boundedBody(response, MAX_MANIFEST_BYTES);
  const manifest = JSON.parse(new TextDecoder().decode(bytes));
  if (manifest.start_url === "/app/" && manifest.short_name === "QRed") {
    await cache.put(url, new Response(bytes, { headers: { "Content-Type": "application/manifest+json" } }));
  }
}

async function prepareApp(signal) {
  if (typeof document === "undefined") return;
  const manifest = document.querySelector('meta[name="qred-offline"]')?.content;
  if (!manifest && import.meta.env.DEV) return;
  const path = location.pathname, files = manifest?.split(" ");
  const main = ["/", "/app/", "/index.html"].includes(path);
  if ((!main && !["/verify.htm", "/verifier.html", "/verifier"].includes(path)) ||
      !files?.length || files.length > MAX_ASSETS || files.some(file => !/^\/assets\/[\w.-]+\.(?:js|css)$/.test(file))) {
    throw new Error("Invalid offline application resource list.");
  }
  await prepareFiles(files, signal, url => publicBytes(url, signal, MAX_BYTES));
  const matches = async response => {
    if (!response?.ok || response.redirected || !response.headers.get("content-type")?.includes("text/html")) return false;
    const html = new TextDecoder().decode(await boundedBody(response, 256 * 1024));
    return html.includes('name="qred-offline" content="' + manifest + '"');
  };
  const entries = main ? new Set([path, "/", "/app/"]) : new Set([path]);
  if (restricted) {
    for (const entry of [...entries]) entries.add(entry + "?crypto=" + profile);

    await Promise.all(assets.map(async pin => {
      const data = await publicBytes(pin.path, signal, pin.bytes);
      try { await checkBytes(data, pin); }
      catch (error) { await discardCached(pin.path); throw error; }
    }));
  }
  const failure = "Could not save this version of QRed. Reload while online and try again.";
  for (const name of await caches.keys()) {
    if (!/^qred-v\d+$/.test(name)) continue;
    const cache = await caches.open(name);
    if (!await cache.match(files[0])) continue;
    if (main && verificationOnly) {
      try { await cacheAppManifest(cache, signal); }
      catch { signal.throwIfAborted(); }
    }
    let page = await cache.match(path);
    const current = await matches(page?.clone());
    if (!current) {
      page = await fetch(path, { signal, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      if (!await matches(page.clone())) throw new Error(failure);
    }
    for (const entry of entries) {
      if (entry === path ? current : await matches(await cache.match(entry))) continue;
      signal.throwIfAborted();
      await cache.put(entry, page.clone());
      if (!await matches(await cache.match(entry))) throw new Error(failure);
    }
    return;
  }
  throw new Error(failure);
}

// Only public application resources are cached. No file, page raster, signed
// text or recognition request is supplied to this preparation path.
export async function prepareOfflineChecking({ signal } = {}) {
  const serviceWorker = globalThis.navigator?.serviceWorker;
  if (!serviceWorker || !globalThis.caches) throw new Error("This browser cannot prepare offline checking.");
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error("Offline preparation timed out. Reconnect and try again.")), 30_000);
  let onControl;
  try {
    const aborted = new Promise((_, reject) => controller.signal.addEventListener("abort", () =>
      reject(controller.signal.reason), { once: true }));
    const prepare = async () => {
      await serviceWorker.ready;
      controller.signal.throwIfAborted();
      if (!serviceWorker.controller) await new Promise(resolve => {
        onControl = () => { if (serviceWorker.controller) resolve(); };
        serviceWorker.addEventListener("controllerchange", onControl);
        onControl();
      });
      controller.signal.throwIfAborted();
      await Promise.all([
        loadPdfTools(),
        !restricted && import("../vc/verify.js"),
        preparePdfSupport(controller.signal),
        prepareApp(controller.signal),
        ...[pdfWorkerUrl, photoWorkerUrl].map(url => publicBytes(url, controller.signal, MAX_BYTES)),
      ]);
      controller.signal.throwIfAborted();
    };
    await Promise.race([prepare(), aborted]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    if (onControl) serviceWorker.removeEventListener("controllerchange", onControl);
    controller.abort();
  }
}

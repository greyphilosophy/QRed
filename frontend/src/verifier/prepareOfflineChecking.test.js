import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { assets } from "../restricted/assets.js";
import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { version } from "pdfjs-dist/package.json";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import photoWorkerUrl from "../qr/photoScan.worker.js?worker&url";
import { prepareOfflineChecking } from "./prepareOfflineChecking.js";

const pdf = vi.hoisted(() => ({ imported: vi.fn(), read: vi.fn(), gate: null }));
vi.mock("../pdf/readPdfText.js", async () => {
  pdf.imported(); await pdf.gate;
  return { withPdfDocument: pdf.read, readPdfPagesWithEvidence: pdf.read };
});
const credential = vi.hoisted(() => ({ imported: vi.fn(), verify: vi.fn() }));
vi.mock("../vc/verify.js", () => {
  credential.imported();
  return { verifyBirthCredential: credential.verify };
});
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };
const body = new TextEncoder().encode("public PDF resource"), base = `/pdfjs/${version}/`;
const entry = path => ({ path, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
const files = [entry("cmaps/UniJIS-UTF16-H.bcmap"), entry("standard_fonts/FoxitSymbol.pfb"), entry("wasm/openjpeg.wasm")];
const read = path => readFileSync(new URL("../../" + path, import.meta.url));
const publicCode = new Map([
  [assets[0].path, gunzipSync(read("vendor/go/verify.wasm.gz"))],
  [assets[1].path, new Blob([read("vendor/go/wasm_exec.js"), "\n", read("scripts/level1/worker.js")])],
]);
let worker, fetch, cached;
function response(bytes = body) { return new Response(bytes, { headers: { "content-type": "application/octet-stream" } }); }
function manifest(entries = files) { return response(JSON.stringify({ version, files: entries })); }

beforeEach(() => {
  worker = new EventTarget(); worker.ready = Promise.resolve(); worker.controller = {};
  vi.stubGlobal("navigator", { serviceWorker: worker }); vi.stubGlobal("crypto", webcrypto);
  fetch = vi.fn(async url => url.endsWith("offline.json") ? manifest() : response());
  cached = new Map();
  vi.stubGlobal("fetch", async (...args) => {
    if (cached.has(args[0])) return cached.get(args[0]).clone();
    const result = await fetch(...args); cached.set(args[0], result.clone()); return result;
  });
  vi.stubGlobal("caches", { match: vi.fn(async url => cached.get(url)?.clone()), keys: vi.fn(async () => ["qred-v7", "unrelated"]),
    open: vi.fn(async () => ({ delete: vi.fn(async url => cached.delete(url)) })) });
  vi.stubGlobal("Worker", vi.fn());
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("waits for service worker control and lazy PDF and credential code without reading a document", async () => {
  const imported = deferred(); pdf.gate = imported.promise;
  worker.controller = null;
  const ready = vi.fn(), pending = prepareOfflineChecking().then(ready);
  await Promise.resolve(); await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled(); expect(pdf.imported).not.toHaveBeenCalled();
  expect(credential.imported).not.toHaveBeenCalled();
  worker.controller = {}; worker.dispatchEvent(new Event("controllerchange"));
  await vi.waitFor(() => expect(pdf.imported).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(6));
  expect(ready).not.toHaveBeenCalled();
  imported.resolve(); await pending;
  expect(credential.imported).toHaveBeenCalledOnce();
  expect(credential.verify).not.toHaveBeenCalled();
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([
    pdfWorkerUrl, photoWorkerUrl, `${base}offline.json`, ...files.map(file => base + file.path),
  ].sort());
  expect(fetch.mock.calls.every(([, options]) => Object.keys(options).join() === "signal")).toBe(true);
  expect(pdf.read).not.toHaveBeenCalled(); expect(Worker).not.toHaveBeenCalled();
});

it("uses at most four support-resource downloads at once", async () => {
  const entries = Array.from({ length: 9 }, (_, n) => entry(`cmaps/Map${n}.bcmap`)), waiting = [];
  let active = 0, maximum = 0;
  fetch.mockImplementation(async url => {
    if (url.endsWith("offline.json")) return manifest(entries);
    if (!url.includes("/cmaps/")) return response();
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => waiting.push(() => { active--; resolve(); }));
    return response();
  });
  const pending = prepareOfflineChecking();
  await vi.waitFor(() => expect(waiting).toHaveLength(4));
  for (let n = 0; n < entries.length; n++) {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(n)); waiting[n]();
  }
  await pending; expect(maximum).toBe(4);
});

it("waits for an older service worker's delayed cache write", async () => {
  const match = caches.match, written = deferred();
  caches.match = vi.fn(async url => url === pdfWorkerUrl ? written.promise : match(url));
  const ready = vi.fn(), pending = prepareOfflineChecking().then(ready);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(pdfWorkerUrl, expect.anything()));
  expect(ready).not.toHaveBeenCalled(); written.resolve(response()); await pending;
});

it("rejects mismatched persisted bytes instead of claiming offline readiness", async () => {
  const match = caches.match;
  caches.match = vi.fn(async url => url === pdfWorkerUrl ? response("different code") : match(url));
  await expect(prepareOfflineChecking()).rejects.toThrow("cached correctly");
});

it("does not claim readiness when online responses cannot be saved", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); caches.match.mockResolvedValue(undefined);
  const pending = expect(prepareOfflineChecking()).rejects.toThrow("could not be saved");
  await vi.waitFor(() => expect(caches.match).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(1500); await pending;
});

it.each(["invalid JSON", "wrong version", "missing files"])("evicts a %s manifest so a cache-first retry can repair it", async kind => {
  cached.set(`${base}offline.json`, response(kind === "invalid JSON" ? "{" : JSON.stringify({
    version: kind === "wrong version" ? "wrong" : version, ...(kind === "wrong version" ? { files } : {}),
  })));
  await expect(prepareOfflineChecking()).rejects.toThrow();
  expect(cached.has(`${base}offline.json`)).toBe(false);
  await expect(prepareOfflineChecking()).resolves.toBeUndefined();
  expect(caches.open.mock.calls.every(([name]) => name === "qred-v7")).toBe(true);
});

it("bounds streamed bytes before a large response can be accumulated", async () => {
  const cancel = vi.fn(), chunk = new Uint8Array(100);
  let reads = 0;
  fetch.mockImplementation(async url => {
    if (url.endsWith("offline.json")) return manifest();
    if (!url.endsWith(".bcmap")) return response();
    return new Response(new ReadableStream({ pull(controller) { reads++; controller.enqueue(chunk); }, cancel }));
  });
  await expect(prepareOfflineChecking()).rejects.toThrow("size limit");
  expect(reads).toBeLessThan(5);
});

it.each([
  ["external URL", [{ ...files[0], path: "https://outside.test/private.pdf" }]],
  ["relative escape", [{ ...files[0], path: "cmaps/../../private.pdf" }]],
  ["duplicate", [files[0], files[0]]],
  ["too many", Array.from({ length: 257 }, (_, n) => entry(`cmaps/Map${n}.bcmap`))],
  ["too large", [{ ...files[0], bytes: 16 * 1024 * 1024 + 1 }]],
])("rejects a %s resource list before requesting its entries", async (_, entries) => {
  fetch.mockImplementation(async url => url.endsWith("offline.json") ? manifest(entries) : response());
  await expect(prepareOfflineChecking()).rejects.toThrow(/resource|limit/);
  expect(fetch.mock.calls.map(([url]) => url).every(url =>
    [pdfWorkerUrl, photoWorkerUrl, `${base}offline.json`].includes(url))).toBe(true);
});

it.each(["corrupt", "short", "html", "redirect", "missing"])("rejects a %s public resource and allows a clean retry", async kind => {
  fetch.mockImplementation(async url => {
    if (url.endsWith("offline.json")) return manifest();
    if (!url.endsWith(".bcmap")) return response();
    if (kind === "corrupt") return response(new Uint8Array(body.length));
    if (kind === "short") return response(body.subarray(1));
    if (kind === "html") return new Response("<html>fallback</html>", { headers: { "content-type": "text/html" } });
    if (kind === "missing") return new Response("missing", { status: 404 });
    const redirected = response(); Object.defineProperty(redirected, "redirected", { value: true }); return redirected;
  });
  await expect(prepareOfflineChecking()).rejects.toThrow();
  fetch.mockImplementation(async url => url.endsWith("offline.json") ? manifest() : response());
  await expect(prepareOfflineChecking()).resolves.toBeUndefined();
});

it("cancels pending control and never fetches after its late arrival", async () => {
  const controller = new AbortController(); worker.controller = null;
  const pending = prepareOfflineChecking({ signal: controller.signal });
  await Promise.resolve(); controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  worker.controller = {}; worker.dispatchEvent(new Event("controllerchange"));
  await Promise.resolve(); expect(fetch).not.toHaveBeenCalled();
});

it("bounds a service worker that never becomes ready", async () => {
  vi.useFakeTimers(); worker.ready = new Promise(() => {});
  const pending = expect(prepareOfflineChecking()).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(30_000); await pending;
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["different revision", "missing script", "invalid path"])("rejects incomplete app preparation (%s)", async failure => {
  const asset = "/assets/main-1234.js";
  const source = failure === "invalid path" ? "/api/keys/default" : asset;
  vi.stubGlobal("document", { querySelector: () => ({ content: source }) });
  vi.stubGlobal("location", { pathname: "/verify.htm", search: "?private" });
  const html = failure === "different revision" ? "/assets/main-4321.js" : asset;
  const put = vi.fn();
  caches.open.mockResolvedValue({ match: async url => cached.get(url)?.clone(), put, delete: vi.fn() });
  fetch.mockImplementation(async url => {
    if (publicCode.has(url)) return response(publicCode.get(url));
    if (url === "/verify.htm") return new Response(`<meta name="qred-offline" content="${html}">`, { headers: { "content-type": "text/html" } });
    if (url === asset && failure === "missing script") return new Response("not found", { status: 404 });
    return url.endsWith("offline.json") ? manifest() : response();
  });
  const error = { "invalid path": /Invalid offline application/, "different revision": /save this version/, "missing script": /checking code/i };
  await expect(prepareOfflineChecking()).rejects.toThrow(error[failure]);
  expect(fetch.mock.calls.map(([url]) => url)).not.toContain("/api/keys/default");
  expect(fetch.mock.calls.some(([url]) => url.includes("?private"))).toBe(false);
  expect(put).not.toHaveBeenCalled();
});

it.each(["/", "/app/"])("prepares both main routes from one public page at %s", async path => {
  const asset = "/assets/main-1234.js", html = `<meta name="qred-offline" content="${asset}">`;
  vi.stubGlobal("document", { querySelector: () => ({ content: asset }) });
  vi.stubGlobal("location", { pathname: path, search: "?private" });
  const put = vi.fn(async (url, page) => cached.set(url, page));
  caches.open.mockResolvedValue({ match: async url => cached.get(url)?.clone(), put, delete: vi.fn() });
  fetch.mockImplementation(async url => {
    if (publicCode.has(url)) return response(publicCode.get(url));
    if (url === path) return new Response(html, { headers: { "content-type": "text/html" } });
    if (url === asset || url === pdfWorkerUrl || url === photoWorkerUrl || url.startsWith(base)) {
      return url.endsWith("offline.json") ? manifest() : response();
    }
    throw new Error("Unexpected request for a second page");
  });
  await prepareOfflineChecking();
  for (const pin of assets) expect(cached.has(pin.path)).toBe(true);
  expect(fetch).toHaveBeenCalledWith(path, expect.objectContaining({ cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" }));
  for (const entry of ["/", "/app/"]) expect(await cached.get(entry).clone().text()).toBe(html);
  expect(put.mock.calls.map(([url]) => url).sort()).toEqual(["/", "/app/"]);
});

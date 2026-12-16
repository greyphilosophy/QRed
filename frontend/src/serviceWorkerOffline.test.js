import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };
function setup({ cached, put = vi.fn().mockResolvedValue(), release = null, simd = true } = {}) {
  const handlers = {}, skipWaiting = vi.fn();
  const cache = { match: vi.fn().mockResolvedValue(cached), put, delete: vi.fn(), add: vi.fn(), addAll: vi.fn() };
  const response = new Response("public resource"), fetch = vi.fn().mockResolvedValue(response);
  const worker = source.replace("const RELEASE = null;", "const RELEASE = " + JSON.stringify(release) + ";");
  vm.runInNewContext(worker, {
    URL, Request, Response, fetch, crypto: webcrypto, btoa, WebAssembly: { validate: () => simd },
    caches: { open: vi.fn().mockResolvedValue(cache), match: cache.match }, self: { skipWaiting,
    location: { origin: "https://qred.test" }, addEventListener: (name, handler) => { handlers[name] = handler; },
  } });
  function request(path, options) {
    let promise;
    handlers.fetch({ request: new Request(`https://qred.test${path}`, options), respondWith: value => { promise = value; } });
    return promise;
  }
  function install() {
    let done;
    handlers.install({ waitUntil: promise => { done = promise; } });
    return done;
  }
  return { request, cache, fetch, response, install, skipWaiting };
}

const hash = value => "sha256-" + createHash("sha256").update(value).digest("base64");
const release = {
  entries: { "/": hash("home"), "/app/": hash("app"), "/verify.htm": hash("verifier") },
  files: {
    "/ocr/v1/eng.traineddata.gz": hash("compressed") + " " + hash("decoded"),
    "/pdfjs/1/font.ttf": hash("font"),
    "/ocr/v1/tesseract-core-lstm.wasm.js": hash("basic"),
    "/ocr/v1/tesseract-core-simd-lstm.wasm.js": hash("simd"),
  },
};

it.each([true, false])("installs only missing or damaged dependencies before publishing all pages (SIMD %s)", async simd => {
  const { install, cache, skipWaiting } = setup({ release, simd });
  cache.match.mockResolvedValueOnce(new Response("decoded")).mockResolvedValueOnce(new Response("bad font"));
  const files = deferred(), pages = deferred();
  cache.add.mockReturnValue(files.promise);
  cache.addAll.mockReturnValue(pages.promise);
  const done = install();
  await vi.waitFor(() => expect(cache.add).toHaveBeenCalledTimes(2));
  const paths = cache.add.mock.calls.map(([request]) => {
    const path = new URL(request.url).pathname;
    expect(request).toMatchObject({ credentials: "omit", redirect: "error", integrity: release.files[path] });
    return path;
  });
  expect(paths.sort()).toEqual([`/ocr/v1/tesseract-core${simd ? "-simd" : ""}-lstm.wasm.js`, "/pdfjs/1/font.ttf"]);
  expect(cache.addAll).not.toHaveBeenCalled();
  files.resolve();
  await vi.waitFor(() => expect(cache.addAll).toHaveBeenCalledOnce());
  expect(cache.addAll.mock.calls[0][0].map(req => [new URL(req.url).pathname, req.integrity])).toEqual(Object.entries(release.entries));
  expect(skipWaiting).not.toHaveBeenCalled();
  pages.resolve();
  await done;
  expect(skipWaiting).toHaveBeenCalledOnce();
});

// A partially installed release must not replace the last working offline pages.
it("keeps the previous release available if a dependency fails during update", async () => {
  const { install, cache, skipWaiting } = setup({ release });
  cache.add.mockRejectedValue(new Error("incomplete"));
  await expect(install()).rejects.toThrow("incomplete");
  expect(cache.addAll).not.toHaveBeenCalled();
  expect(skipWaiting).not.toHaveBeenCalled();
});

it("uses the network for navigation without overwriting the installed page or preparing files again", async () => {
  const cached = new Response("verifier");
  const { request, cache, fetch, response } = setup({ release, cached });
  await expect(request("/verify.htm")).resolves.toBe(response);
  // A fresh HTTP cache response would bypass the integrity check on an offline launch.
  expect(fetch).toHaveBeenCalledWith(expect.any(Request), { cache: "no-store" });
  expect(cache.put).not.toHaveBeenCalled();
  expect(cache.match).not.toHaveBeenCalled();
  expect(cache.add).not.toHaveBeenCalled();
  fetch.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("", { status: 503 }));
  await expect(request("/verify.htm")).resolves.toBe(cached);
  await expect(request("/verify.htm")).resolves.toBe(cached);
});

// Explicit offline preparation relies on a resolved response
// also having finished its public-resource cache write.
it.each(["/assets/readPdfText-abcdefgh.js", "/assets/pdf.worker.min-abcdefgh.mjs", "/pdfjs/6.1.200/offline.json", "/pdfjs/6.1.200/cmaps/UniJIS-UTF16-H.bcmap"])(
  "waits for a persistent public cache write before completing %s", async path => {
    const stored = deferred(), put = vi.fn(() => stored.promise), test = setup({ put }), finished = vi.fn();
    const pending = test.request(path).then(finished);
    await vi.waitFor(() => expect(put).toHaveBeenCalledOnce());
    expect(finished).not.toHaveBeenCalled(); stored.resolve(); await pending;
    expect(finished).toHaveBeenCalledWith(test.response);
  });

// A full cache must not break otherwise available online code.
// The explicit preparation action separately verifies storage.
it("preserves online resource delivery if the public cache is full", async () => {
  const test = setup({ put: vi.fn().mockRejectedValue(new Error("Cache full")) });
  await expect(test.request("/pdfjs/6.1.200/offline.json")).resolves.toBe(test.response);
});

it("reuses the cached versioned manifest without an offline network request", async () => {
  const cached = new Response("manifest"), test = setup({ cached });
  await expect(test.request("/pdfjs/6.1.200/offline.json")).resolves.toBe(cached);
  expect(test.fetch).not.toHaveBeenCalled(); expect(test.cache.put).not.toHaveBeenCalled();
});

it("does not start caching arbitrary JSON or API data", async () => {
  const test = setup();
  await test.request("/document.json");
  expect(test.cache.put).not.toHaveBeenCalled();
  test.fetch.mockClear(); expect(test.request("/api/private.json")).toBeUndefined();
  expect(test.fetch).not.toHaveBeenCalled();
});

it("leaves registry refresh and authenticated offline storage to the registry client", () => {
  const test = setup();
  expect(test.request("/registry/issuers.jws")).toBeUndefined();
  expect(test.request("/api/registry/freshness")).toBeUndefined();
  expect(test.fetch).not.toHaveBeenCalled();
});

it("bypasses the offline cache for a no-store key request even on the verifier's own domain", () => {
  const test = setup();
  expect(test.request("/.well-known/did.json", { cache: "no-store" })).toBeUndefined();
  expect(test.fetch).not.toHaveBeenCalled();
});

it.each(["/", "/index.html", "/app", "/app/index.html", "/verify.htm", "/verify", "/verifier.html", "/verifier",
  "/pdfjs/1/font.ttf", "/ocr/v1/eng.traineddata.gz", "/assets/registry.js"])(
  "refuses an altered copy of %s and never substitutes an unchecked response", async path => {
    const protectedFiles = { ...release, files: { ...release.files, "/assets/registry.js": hash("reviewed") } };
    const { request, fetch, cache } = setup({ release: protectedFiles, cached: new Response("altered") });
    fetch.mockRejectedValue(new Error("offline"));
    const response = await request(path);
    expect(response.status).toBe(503);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/plain/);
    expect(await response.text()).toContain("failed its integrity check");
    expect(cache.delete).toHaveBeenCalledOnce();
    if (Object.hasOwn(protectedFiles.files, path)) expect(fetch).not.toHaveBeenCalled();
  });

it("opens aliases only from the canonical release cache, even with a query", async () => {
  const { request, fetch, cache } = setup({ release, cached: new Response("verifier") });
  fetch.mockRejectedValue(new Error("offline"));
  expect(await (await request("/verifier.html?mode=local")).text()).toBe("verifier");
  expect(cache.match).toHaveBeenCalledWith("/verify.htm");
});

it("serves the original verified bytes offline and pins downloads used for repair", async () => {
  const { request, fetch, cache } = setup({ release });
  const path = "/ocr/v1/eng.traineddata.gz";
  for (const encoding of ["compressed", "decoded"]) {
    cache.match.mockResolvedValueOnce(new Response(encoding));
    expect(await (await request(path)).text()).toBe(encoding);
  }
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(new Response("compressed"));
  expect(await (await request(path)).text()).toBe("compressed");
  expect(fetch.mock.calls[0][0]).toMatchObject({ integrity: release.files[path], credentials: "omit", redirect: "error" });
  expect(cache.put.mock.calls[0][0]).toBe(path);
  expect(await cache.put.mock.calls[0][1].text()).toBe("compressed");
  expect(cache.delete).not.toHaveBeenCalled();
});

it("repairs a lost launch page only with that release's exact online bytes", async () => {
  const { request, fetch, cache } = setup({ release });
  fetch.mockResolvedValueOnce(new Response("updated or changed")).mockResolvedValueOnce(new Response("home"));
  expect(await (await request("/")).text()).toBe("updated or changed");
  expect(cache.put).not.toHaveBeenCalled();
  expect(await (await request("/")).text()).toBe("home");
  expect(cache.put).toHaveBeenCalledOnce();
  expect(await cache.put.mock.calls[0][1].text()).toBe("home");
});

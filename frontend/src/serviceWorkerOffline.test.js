import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };
function setup({ cached, put = vi.fn().mockResolvedValue() } = {}) {
  const handlers = {}, cache = { match: vi.fn().mockResolvedValue(cached), put };
  const response = new Response("public resource"), fetch = vi.fn().mockResolvedValue(response);
  vm.runInNewContext(source, { URL, fetch, caches: { open: vi.fn().mockResolvedValue(cache) }, self: {
    location: { origin: "https://qred.test" }, addEventListener: (name, handler) => { handlers[name] = handler; },
  } });
  function request(path, options) {
    let promise;
    handlers.fetch({ request: new Request(`https://qred.test${path}`, options), respondWith: value => { promise = value; } });
    return promise;
  }
  return { request, cache, fetch, response };
}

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

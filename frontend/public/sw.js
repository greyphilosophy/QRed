// Service Worker for QRed — offline PWA support
// Production builds supply the release manifest. Development uses runtime caching.
const RELEASE = null;

const ENTRY_ALIASES = new Map([
  ["/index.html", "/"], ["/app/index.html", "/app/"], ["/app", "/app/"],
  ["/verifier.html", "/verify.htm"], ["/verifier", "/verify.htm"], ["/verify", "/verify.htm"],
]);

const CACHE_VERSION = "v7";
const CACHE_NAME = `qred-${CACHE_VERSION}`;
const STATIC_ORIGINS = new Set([self.location.origin]);
const JS_CSS_ASSET_RE = /\.(?:m?js|css|woff2?|ttf|otf|pfb|bcmap|wasm|traineddata\.gz|png|jpg|jpeg|webp|svg|ico)$/i;
// Vite bundles include a content hash; PDF resources include the PDF.js version.
const VERSIONED_ASSET_RE = /^\/(?:assets\/|pdfjs\/[^/]+\/|ocr\/v\d+\/)/;

function publicRequest(path, integrity) {
  return new Request(new URL(path, self.location.origin), {
    cache: Object.hasOwn(RELEASE.entries, path) ? "no-cache" : "default",
    integrity, mode: "same-origin", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
  });
}

async function matchesRelease(response, integrity) {
  if (response?.status !== 200 || response.redirected) return false;
  const hash = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
  return integrity.split(" ").includes("sha256-" + btoa(String.fromCharCode(...new Uint8Array(hash))));
}

async function checkedCopy(cache, request, integrity) {
  const saved = await cache.match(request);
  if (!saved) return;
  if (await matchesRelease(saved.clone(), integrity)) return saved;
  await cache.delete(request);
  return new Response("QRed stopped because a saved file failed its integrity check. Reconnect and reload to restore it.", {
    status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

async function launchPage(request, entry) {
  const integrity = RELEASE.entries[entry];
  let online;
  try { online = await fetch(request, { cache: "no-store" }); } catch { /* Use the installed release offline. */ }
  if (online?.ok) {
    try {
      if (!new URL(request.url).search && await matchesRelease(online.clone(), integrity)) {
        const cache = await caches.open(CACHE_NAME);
        if (!await cache.match(entry)) await cache.put(entry, online.clone());
      }
    } catch { /* Storage is optional for a successful online launch. */ }
    return online;
  }
  const cache = await caches.open(CACHE_NAME);
  return await checkedCopy(cache, entry, integrity) || online || Response.error();
}

async function releaseFile(path, integrity) {
  const cache = await caches.open(CACHE_NAME);
  const saved = await checkedCopy(cache, path, integrity);
  if (saved) return saved;
  const response = await fetch(publicRequest(path, integrity));
  if (response.ok) {
    try { await cache.put(path, response.clone()); } catch { /* A valid download works without storage. */ }
  }
  return response;
}

async function installVerifier() {
  if (!RELEASE) return;
  const cache = await caches.open(CACHE_NAME);
  // A WebAssembly function type with one v128 parameter selects Tesseract's SIMD core.
  const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 1, 123, 0]));
  const files = Object.entries(RELEASE.files).filter(([path]) =>
    !path.endsWith("-lstm.wasm.js") || path.endsWith("-simd-lstm.wasm.js") === simd);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < files.length) {
      const [path, integrity] = files[next++];
      const cached = await cache.match(path);
      if (await matchesRelease(cached, integrity)) continue;
      await cache.add(publicRequest(path, integrity));
    }
  }));
  await cache.addAll(Object.entries(RELEASE.entries).map(([path, hash]) => publicRequest(path, hash)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(installVerifier().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

function isApiRequest(url) {
  return url.pathname.startsWith("/api");
}

function isNavigationRequest(request) {
  return request.mode === "navigate" || (request.method === "GET" && request.headers.get("accept")?.includes("text/html"));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.cache === "no-store") return;
  const url = new URL(request.url);

  // API calls: bypass SW entirely — verifier fetches /api/keys/* fresh
  if (isApiRequest(url) || url.pathname === "/registry/issuers.jws" || url.pathname.startsWith("/registry/status/")) return;

  if (!STATIC_ORIGINS.has(url.origin)) return;
  const entry = ENTRY_ALIASES.get(url.pathname) ?? url.pathname;
  if (RELEASE && Object.hasOwn(RELEASE.entries, entry)) {
    event.respondWith(launchPage(request, entry));
    return;
  }
  if (RELEASE && Object.hasOwn(RELEASE.files, url.pathname)) {
    event.respondWith(releaseFile(url.pathname, RELEASE.files[url.pathname]));
    return;
  }

  // Navigations / HTML: network-first, cache fallback
  if (isNavigationRequest(request) || url.pathname.endsWith(".html") || url.pathname.endsWith(".htm")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Versioned assets need no background refresh: a changed version has a new
  // URL. Reusing these cached resources must not make network requests.
  // Other static assets retain background refresh for their unversioned URLs.
  if (JS_CSS_ASSET_RE.test(url.pathname) || /^\/pdfjs\/[^/]+\/offline\.json$/.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached && VERSIONED_ASSET_RE.test(url.pathname)) return cached;
          const fetchPromise = fetch(request)
            .then(async (response) => {
              if (response && response.ok) {
                try { await cache.put(request, response.clone()); } catch { /* Online response remains usable. */ }
              }
              return response;
            })
            .catch((error) => { if (cached) return cached; throw error; });
          return cached || fetchPromise;
        })
      )
    );
    return;
  }

  // Everything else: network-first with cache fallback
  event.respondWith(
    fetch(request).then((response) => {
      if (response && response.ok && JS_CSS_ASSET_RE.test(url.pathname)) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      }
      return response;
    }).catch(() => caches.match(request))
  );
});

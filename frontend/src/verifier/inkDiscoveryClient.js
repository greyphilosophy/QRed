import workerUrl from "./inkDiscovery.worker.js?worker&url";
import { INK_DISCOVERY_LIMITS, planInkDiscovery, finishInkDiscovery } from "./inkDiscovery.js";

// Cache only public, content-hashed application code. Warming is optional:
// failure cannot stop the existing primary OCR or require another model.
let preparation;
const discard = image => { try { if (image?.data?.byteLength) image.data.fill(0); } catch { /* Already transferred. */ } };
const ownedTile = (image, width, height) => image?.width === width && image?.height === height && ArrayBuffer.isView(image?.data)
  && image.data.BYTES_PER_ELEMENT === 1 && image.data.length === width * height * 4
  && image.data.byteOffset === 0 && image.data.byteLength === image.data.buffer.byteLength && image.data.buffer instanceof ArrayBuffer;
export function prepareInkDiscovery() {
  if (typeof navigator === "undefined" || !navigator.serviceWorker?.controller) return Promise.resolve(false);
  return preparation ??= Promise.resolve().then(() => fetch(workerUrl)).then(async response => {
    if (!response.ok) throw new Error("Unavailable");
    await response.arrayBuffer(); return true;
  }).catch(() => { preparation = undefined; return false; });
}

// A source can be the retained original-view canvas or an adapter exposing
// {width,height,readTile(x,y,w,h)}. Tiles may be read synchronously or with a
// Promise. Nothing asks for a resized/contrast-enhanced copy or full-frame read.
export function discoverUnobservedInk(source, observedWords, {
  signal, timeBudgetMs = 1000, maxPixels = INK_DISCOVERY_LIMITS.maxPixels,
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Inspection cancelled", "AbortError")); return; }
    const started = performance.now();
    const budget = Number.isFinite(timeBudgetMs) ? Math.max(0, Math.min(INK_DISCOVERY_LIMITS.maxMs, timeBudgetMs)) : 0;
    const plan = planInkDiscovery(source, observedWords, { maxPixels });
    if (!plan.tiles.length || budget <= 0) {
      resolve(finishInkDiscovery(plan, [], budget <= 0 ? "deadline" : undefined)); return;
    }
    if (typeof Worker === "undefined") { resolve(finishInkDiscovery(plan, [], "unsupported")); return; }
    let worker, timer, finished = false, next = 0, pendingIndex = null;
    const results = [];
    const finish = (reason, error) => {
      if (finished) return;
      finished = true; clearTimeout(timer); signal?.removeEventListener("abort", abort);
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate(); worker = null;
      }
      // A requested tile can have consumed its pixel allocation before a hard
      // timeout/error. Count that bounded work, but never claim its area scanned.
      if (pendingIndex !== null && !results.some(row => row.index === pendingIndex)) {
        results.push({ index: pendingIndex, regions: [], complete: false, reason: reason || "incomplete",
          processedPixels: plan.tiles[pendingIndex].pixels, scannedPixels: 0 });
      }
      if (error) reject(error); else resolve(finishInkDiscovery(plan, results, reason));
    };
    const abort = () => finish(undefined, new DOMException("Inspection cancelled", "AbortError"));
    const remaining = () => budget - (performance.now() - started);
    let readTile;
    try {
      if (typeof source.readTile === "function") readTile = (...args) => source.readTile(...args);
      else {
        const context = source.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Unavailable");
        readTile = (...args) => context.getImageData(...args);
      }
    } catch (error) { finish("read-error", error?.name === "AbortError" ? error : undefined); return; }
    async function sendTile() {
      if (finished) return;
      if (remaining() <= 0) { finish("deadline"); return; }
      if (next >= plan.tiles.length) { finish(); return; }
      const tile = plan.tiles[next++], b = tile.box;
      pendingIndex = tile.index;
      const width = b.x1 - b.x0, height = b.y1 - b.y0;
      let image, owned = false;
      try {
        image = await readTile(b.x0, b.y0, width, height);
        owned = ownedTile(image, width, height);
        if (finished) { if (owned) discard(image); return; }
        if (!owned) throw new Error("Invalid tile");
        if (signal?.aborted) { discard(image); abort(); return; }
        if (remaining() <= 0) { discard(image); finish("deadline"); return; }
        // Ownership of a fresh tile only is transferred. An adapter must never
        // return a view into its retained source image, even if it happens to fit.
        worker.postMessage({ type: "tile", image: { data: image.data, width, height }, tile, remainingMs: remaining() }, [image.data.buffer]);
      } catch (error) {
        if (owned) discard(image);
        if (!finished) finish("read-error", error?.name === "AbortError" ? error : undefined);
      }
    }
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => finish("deadline"), Math.max(0, remaining()));
    try {
      worker = new Worker(workerUrl, { type: "module" });
      let ready = false;
      worker.onmessage = ({ data }) => {
        if (finished) return;
        if (data?.type === "ready" && !ready) { ready = true; void sendTile(); return; }
        if (data?.type !== "tile" || !ready || data.result?.index !== pendingIndex) { finish("worker-error"); return; }
        const row = data.result, tile = plan.tiles[pendingIndex];
        const corePixels = (tile.core.x1 - tile.core.x0) * (tile.core.y1 - tile.core.y0);
        if (!Array.isArray(row.regions) || row.regions.length > INK_DISCOVERY_LIMITS.maxTileCandidates
            || typeof row.complete !== "boolean" || row.processedPixels !== tile.pixels
            || ![0, corePixels].includes(row.scannedPixels) || row.regions.some(region => {
              const b = region?.bbox;
              return !b || ![b.x0, b.y0, b.x1, b.y1, region.ink, region.glyphs].every(Number.isFinite)
                || b.x0 < 0 || b.y0 < 0 || b.x1 > plan.width || b.y1 > plan.height || b.x1 <= b.x0 || b.y1 <= b.y0
                || region.ink <= 0 || region.glyphs < 5;
            })) { finish("worker-error"); return; }
        results.push(row); pendingIndex = null;
        if (!row.complete) { finish(row.reason || "incomplete"); return; }
        void sendTile();
      };
      worker.onerror = event => { event.preventDefault?.(); finish("worker-error"); };
      worker.onmessageerror = () => finish("worker-error");
      // Do not transfer recognized text, caller functions, or a signed record.
      const { width, height, glyphHeight, kernel, horizontal, pad, observations } = plan;
      const scratch = { pixels: Math.max(...plan.tiles.map(tile => tile.pixels)),
        dimension: Math.max(...plan.tiles.flatMap(({ box }) => [box.x1 - box.x0, box.y1 - box.y0])) };
      worker.postMessage({ type: "start", plan: { width, height, glyphHeight, kernel, horizontal, pad, observations }, scratch });
    } catch (error) { finish("worker-error", error?.name === "AbortError" ? error : undefined); }
  });
}

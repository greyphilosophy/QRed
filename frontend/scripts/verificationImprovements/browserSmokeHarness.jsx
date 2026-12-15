// Local validation entry, excluded from QRed's production entry points.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PhotoTextVerification } from "../../src/verifier/PhotoTextVerification.jsx";
import { discoverUnobservedInk, prepareInkDiscovery } from "../../src/verifier/inkDiscoveryClient.js";
import { INK_DISCOVERY_LIMITS } from "../../src/verifier/inkDiscovery.js";
import { comparePageReading } from "../../src/verifier/photoReading.js";
import { createPhotoOcrReader } from "../../src/verifier/photoOcr.js";
import { createReviewItems } from "../../src/verifier/reviewFindings.js";
import { preparePhotoScanner, scanPhotoInWorker } from "../../src/qr/photoScanClient.js";
import { assets, checkBytes } from "../../src/restricted/assets.js";
import { verifyQRedSeals } from "../../src/qredVerifier.js";
import { qrPayloadBytes } from "../../src/sealFormat.js";
import "../../src/app.css";
import "../../src/verification.css";

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
  .map(value => value.toString(16).padStart(2, "0")).join("");
async function within(promise, ms, message) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]); }
  finally { clearTimeout(timer); }
}

// Observational wrapper only: every worker is a real browser Worker using the
// emitted production URL. We never replace worker results or implementation.
const NativeWorker = window.Worker, workers = [], live = new Set();
let maxLive = 0, onInkTransfer = null;
window.Worker = class ObservedWorker extends NativeWorker {
  constructor(url, options) {
    super(url, options);
    this.record = { id: workers.length + 1, url: String(url), options, messages: [], terminated: false, errors: [] };
    workers.push(this.record); live.add(this.record.id); maxLive = Math.max(maxLive, live.size);
    this.addEventListener("error", event => this.record.errors.push(String(event.message || "Worker error")));
  }
  postMessage(message, transfer) {
    const record = { type: message?.type || "scan", keys: Object.keys(message || {}).sort() };
    if (this.record.url.startsWith("blob:")) {
      assert(message.source instanceof ArrayBuffer && message.source.byteLength === assets[0].bytes &&
        ["digest", "verify"].includes(message.request?.op), "Unexpected local worker operation");
      record.type = message.request.op;
    }
    if (message?.type === "start") {
      record.planKeys = Object.keys(message.plan || {}).sort();
      record.observationKeys = [...new Set((message.plan?.observations || []).flatMap(Object.keys))].sort();
    }
    if (message?.image?.data) {
      record.width = message.image.width; record.height = message.image.height;
      record.bytesBeforeTransfer = message.image.data.byteLength;
    }
    super.postMessage(message, transfer);
    if (message?.image?.data) record.bytesAfterTransfer = message.image.data.byteLength;
    this.record.messages.push(record);
    if (message?.type === "tile") onInkTransfer?.();
  }
  terminate() {
    this.record.terminated = true; live.delete(this.record.id);
    super.terminate();
  }
};

let state = {}, root;
const idle = () => assert(live.size === 0, `Leaked browser workers: ${[...live].join(", ")}`);
const pixels = canvas => canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
const canvasDigest = canvas => digest(pixels(canvas));
function adapter(canvas, reads) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return { width: canvas.width, height: canvas.height, readTile(x, y, width, height) {
    reads.push({ x, y, width, height, pixels: width * height });
    return context.getImageData(x, y, width, height);
  } };
}
async function loadPng(base64) {
  const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
  const blob = new Blob([bytes], { type: "image/png" });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  try { canvas.getContext("2d", { willReadFrequently: true }).drawImage(bitmap, 0, 0); }
  finally { bitmap.close(); }
  return { canvas, blob, pngSha256: await digest(bytes), pixelSha256: await canvasDigest(canvas) };
}

async function runInk({ timeBudgetMs = 3000, maxPixels = INK_DISCOVERY_LIMITS.maxPixels, primary = false } = {}) {
  assert(state.canvas, "Load the original PNG before inspecting ink");
  idle();
  const before = await canvasDigest(state.canvas), reads = [], start = performance.now(), workerStart = workers.length;
  const result = await discoverUnobservedInk(adapter(state.canvas, reads), state.observations, { timeBudgetMs, maxPixels });
  const elapsedMs = performance.now() - start, after = await canvasDigest(state.canvas);
  assert(before === after, "Ink discovery changed retained original pixels");
  assert(result.coverage.processedPixels <= Math.min(maxPixels, INK_DISCOVERY_LIMITS.maxPixels), "Ink pixel budget exceeded");
  assert(result.regions.length <= INK_DISCOVERY_LIMITS.maxRegions, "Ink region budget exceeded");
  for (const worker of workers.slice(workerStart)) {
    for (const message of worker.messages) {
      if (message.type === "start") {
        assert(message.planKeys.every(key => ["width", "height", "glyphHeight", "kernel", "horizontal", "pad", "observations"].includes(key)), "Unexpected ink worker inputs");
        assert(message.observationKeys.every(key => ["x0", "y0", "x1", "y1"].includes(key)), "Ink worker received wording or non-geometric observations");
      }
      if (message.type === "tile") assert(message.bytesAfterTransfer === 0, "Tile ownership was not transferred");
    }
  }
  idle();
  if (primary) state.primaryInk = result;
  return { result, elapsedMs, beforeSha256: before, afterSha256: after, reads, workerIds: workers.slice(workerStart).map(worker => worker.id) };
}

async function cancelInk(mode = "pending-read") {
  idle();
  const before = await canvasDigest(state.canvas), reads = [], source = adapter(state.canvas, reads);
  const controller = new AbortController(), workerStart = workers.length, start = performance.now();
  let release, held, readStarted;
  const requested = new Promise(resolve => { readStarted = resolve; });
  if (mode === "pending-read") {
    const originalRead = source.readTile;
    source.readTile = (...args) => {
      held = originalRead(...args); readStarted();
      return new Promise(resolve => { release = () => resolve(held); });
    };
  } else onInkTransfer = () => { onInkTransfer = null; setTimeout(() => controller.abort(), 0); };
  let name;
  const pending = discoverUnobservedInk(source, state.observations, { signal: controller.signal, timeBudgetMs: 3000 })
    .then(() => "resolved", error => error.name);
  try {
    if (mode === "pending-read") {
      await within(requested, 4000, "Worker did not request an original tile");
      controller.abort();
    }
    name = await within(pending, 4000, "Ink cancellation did not settle");
  } finally {
    controller.abort(); onInkTransfer = null; release?.(); await afterPaint();
  }
  const after = await canvasDigest(state.canvas);
  assert(name === "AbortError", `Expected AbortError, received ${name}`);
  assert(before === after, "Cancellation changed retained original pixels");
  assert(workers.length > workerStart, "Cancellation did not exercise a browser Worker");
  const lateOwnedTileErased = held ? held.data.every(value => value === 0) : null;
  if (held) assert(lateOwnedTileErased, "Late owned tile was not cleared after cancellation");
  idle();
  return { mode, errorName: name, elapsedMs: performance.now() - start, beforeSha256: before, afterSha256: after,
    lateOwnedTileErased, reads, workerIds: workers.slice(workerStart).map(worker => worker.id) };
}

async function deadlineInk() {
  idle();
  const before = await canvasDigest(state.canvas), reads = [], source = adapter(state.canvas, reads), originalRead = source.readTile;
  let release, held;
  source.readTile = (...args) => {
    held = originalRead(...args);
    return new Promise(resolve => { release = () => resolve(held); });
  };
  const timeBudgetMs = 25, start = performance.now(), workerStart = workers.length;
  const result = await discoverUnobservedInk(source, state.observations, { timeBudgetMs });
  const elapsedMs = performance.now() - start;
  release?.(); await afterPaint();
  const after = await canvasDigest(state.canvas);
  assert(result.complete === false && result.reason === "deadline", "External discovery deadline did not end pending work");
  assert(before === after, "Deadline changed retained original pixels");
  const lateOwnedTileErased = held ? held.data.every(value => value === 0) : null;
  if (held) assert(lateOwnedTileErased, "Late owned tile was not cleared after timeout");
  idle();
  return { result, elapsedMs, timeBudgetMs, beforeSha256: before, afterSha256: after, reads, lateOwnedTileErased,
    workerIds: workers.slice(workerStart).map(worker => worker.id),
    scope: "Deterministic client deadline: a requested original tile is withheld until the real client returns; not a worker CPU throughput measurement." };
}

async function runQr({ pngBase64, publicKey }) {
  idle();
  const loaded = await loadPng(pngBase64), canvas = loaded.canvas, stages = [], workerStart = workers.length;
  try {
    const image = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height), start = performance.now();
    // Expected text and payload never enter the scanner. The issuer public key
    // is the only non-pixel verification input, as in the application.
    const action = await scanPhotoInWorker(image, { publicKey, returnPayload: true, onStage: stage => stages.push(stage) });
    const elapsedMs = performance.now() - start;
    assert(image.data.byteLength === 0, "QR frame ownership was not transferred");
    const after = await canvasDigest(canvas);
    assert(loaded.pixelSha256 === after, "QR scanning changed retained original pixels");
    const payloads = action.status === "found" ? [action.text] : action.status === "found-multiple" ? action.texts : [];
    const decoded = [];
    for (const text of payloads) {
      const verification = await verifyQRedSeals([text], publicKey);
      decoded.push({ payloadSha256: await digest(qrPayloadBytes(text)), status: verification.status,
        signatureValid: verification.signature_valid === true });
    }
    idle();
    return { status: action.status, timedOut: Boolean(action.timedOut), elapsedMs, decoded, stages,
      pngSha256: loaded.pngSha256, beforeSha256: loaded.pixelSha256, afterSha256: after,
      workerIds: workers.slice(workerStart).map(worker => worker.id) };
  } finally { canvas.width = canvas.height = 0; }
}

async function checkBuildGate({ word }) {
  assert(state.primaryInk, "Run actual discovery before checking the reader's build gate");
  const before = await canvasDigest(state.canvas), calls = [], factoryCalls = [], recognizeCalls = [];
  let terminated = false;
  const prepared = document.createElement("canvas");
  const engine = {
    async setParameters() {},
    async recognize(image, options, outputs) {
      recognizeCalls.push({ originalCanvas: image === state.canvas, optionKeys: Object.keys(options), outputs });
      return { data: { blocks: [{ paragraphs: [{ lines: [{ words: [word] }] }] }] } };
    },
    async terminate() { terminated = true; },
  };
  const reader = createPhotoOcrReader(async (language, mode) => { factoryCalls.push({ language, mode }); return engine; },
    async () => ({ canvas: prepared, codes: [] }), {
      // No inspectInk override: this checks the compiled environment default.
      discoverInk: async (input, observations, options) => {
        calls.push({ originalCanvas: input === state.canvas, observations,
          maxPixels: options.maxPixels, timeBudgetMs: options.timeBudgetMs, aborted: options.signal.aborted });
        return state.primaryInk;
      },
    });
  let reading;
  try { reading = await reader.read(state.canvas); }
  finally { reader.dispose(); }
  assert(calls.length === 1, "Opt-in build flag did not reach the reader's default inspectInk option");
  assert(calls[0].originalCanvas, "Reader passed a prepared image to discovery");
  assert(calls[0].observations.every(observation => Object.keys(observation).every(key => ["confidence", "bbox"].includes(key))), "Reader leaked wording into discovery");
  assert(reading.words.length === 1 && reading.words[0].text === word.text, "Gate integration changed the primary reading");
  assert(JSON.stringify(reading.inkInspection) === JSON.stringify(state.primaryInk), "Gate integration lost the discovery result");
  assert(recognizeCalls.length === 1 && recognizeCalls[0].originalCanvas && !recognizeCalls[0].optionKeys.length, "Unexpected primary recognition inputs");
  assert(terminated && prepared.width === 0 && prepared.height === 0, "Gate integration did not release its fake reader/prepared canvas");
  assert(await canvasDigest(state.canvas) === before, "Gate integration changed original pixels");
  return { scope: "Compiled default-on gate integration only; injected fake primary engine and preparation bridge, not OCR.",
    inspectInkOptionSupplied: false, buildFlag: import.meta.env?.VITE_ENABLE_INK_DISCOVERY,
    factoryCalls, recognizeCalls, discoveryCalls: calls, engineTerminated: terminated, originalPixelSha256: before };
}

async function mountReview({ seals, publicKey, reading }) {
  assert(state.primaryInk, "Run actual original-pixel discovery before mounting review");
  const verified = await verifyQRedSeals(seals, publicKey);
  assert(verified.status === "VALID" && verified.signature_valid === true, "Demo seal was not authenticated");
  const comparison = comparePageReading(verified.content, { ...reading, inkInspection: state.primaryInk },
    { width: state.canvas.width, height: state.canvas.height }, verified.evidence, { pageNumber: verified.page_number });
  const items = createReviewItems(comparison);
  assert(items.some(item => item.id.startsWith("ink-") && item.inspection), "Actual discovery produced no inspection UI item");
  state.url = URL.createObjectURL(state.blob);
  const page = { id: verified.document_id, page: verified, captureId: "browser-smoke-original",
    reference: "original PNG with saved independent OCR", width: state.canvas.width, height: state.canvas.height,
    url: state.url, state: comparison.status, comparison };
  const snapshot = { pages: [page], ready: false, preparing: false, error: "" };
  const checks = { subscribe: () => () => {}, getSnapshot: () => snapshot, update() {}, prepare: () => Promise.resolve(), retry() {} };
  root = createRoot(document.getElementById("smoke-root"));
  flushSync(() => root.render(<main className="homepage qred-app qred-view-check"><div className="qred-shell">
    <section className="verification-card"><PhotoTextVerification results={[verified]} seals={seals} publicKey={publicKey}
      checks={checks} /></section></div></main>));
  await afterPaint();
  return { sealStatus: verified.status, signatureValid: verified.signature_valid, comparisonStatus: comparison.status,
    wordCount: reading.words.length, differenceCount: comparison.differences.length,
    items: items.map(({ id, reason, inspection }) => ({ id, reason, inspection: Boolean(inspection) })),
    scope: "Actual inspection UI and discovery result, using previously saved independent OCR words; no new browser OCR." };
}

async function warmOffline() {
  assert("serviceWorker" in navigator, "Service workers unavailable");
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await within(navigator.serviceWorker.ready, 10000, "Service worker did not become ready");
  if (!navigator.serviceWorker.controller) await within(new Promise(resolve => {
    const controlled = () => {
      if (!navigator.serviceWorker.controller) return;
      navigator.serviceWorker.removeEventListener("controllerchange", controlled); resolve();
    };
    navigator.serviceWorker.addEventListener("controllerchange", controlled); controlled();
  }), 10000, "Service worker did not control the tab");
  assert(await prepareInkDiscovery(), "Ink worker warm failed");
  await within(preparePhotoScanner(), 10000, "Photo scanner warm did not finish");
  const workerUrls = new Set();
  for (const worker of workers) {
    if (worker.url.startsWith("blob:")) {
      assert(worker.messages.length === 1 && ["digest", "verify"].includes(worker.messages[0].type),
        "Only single-use verification workers may have temporary URLs");
    } else workerUrls.add(new URL(worker.url, location.href).href);
  }
  for (const asset of assets) {
    const response = await caches.match(asset.path);
    assert(response?.ok, "Missing cached verification resource");
    await checkBytes(new Uint8Array(await response.arrayBuffer()), asset);
  }
  const cached = [];
  for (const url of workerUrls) {
    let found;
    for (let attempt = 0; attempt < 20 && !found; attempt++) {
      found = await caches.match(url);
      if (!found) await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert(found?.ok, `Worker not cached: ${url}`);
    assert(/\/assets\/.+-[^/]+\.js$/.test(new URL(url).pathname), "Smoke must use production content-hashed workers");
    cached.push({ path: new URL(url).pathname, bytes: (await found.arrayBuffer()).byteLength });
  }
  return { controller: navigator.serviceWorker.controller.scriptURL, cacheNames: await caches.keys(), cachedWorkers: cached };
}

window.__qredBrowserSmoke = {
  async initialize({ pngBase64, observations }) {
    assert(!state.canvas, "Harness already initialized");
    assert(observations.every(word => Object.keys(word).every(key => ["bbox", "confidence"].includes(key))), "Discovery initialization contains wording");
    state = { ...await loadPng(pngBase64), observations };
    return { width: state.canvas.width, height: state.canvas.height, pngSha256: state.pngSha256,
      pixelSha256: state.pixelSha256, userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints,
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio }, limits: INK_DISCOVERY_LIMITS };
  },
  runInk, cancelInk, deadlineInk, runQr, checkBuildGate, mountReview, warmOffline,
  diagnostics: () => ({ workers, liveWorkers: live.size, maxLiveWorkers: maxLive }),
  async cleanup() {
    if (root) flushSync(() => root.unmount());
    root = undefined;
    if (state.url) URL.revokeObjectURL(state.url);
    if (state.canvas) state.canvas.width = state.canvas.height = 0;
    state = {}; await afterPaint(); idle();
    assert(!document.querySelector("dialog[open]"), "Open dialog after cleanup");
    assert(document.body.style.overflow !== "hidden", "Body scroll lock remained after cleanup");
    const diagnostics = { workers, liveWorkers: live.size, maxLiveWorkers: maxLive,
      dialogCount: document.querySelectorAll("dialog").length, bodyOverflow: document.body.style.overflow };
    window.Worker = NativeWorker;
    return diagnostics;
  },
};

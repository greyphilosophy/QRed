#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createServer } from "vite";

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  assert.ok(["--corpus", "--output", "--mode", "--keys", "--filter", "--present-only", "--budget-ms"].includes(process.argv[i]));
  assert.ok(process.argv[i + 1]); args[process.argv[i].slice(2)] = process.argv[i + 1];
}
assert.ok(args.corpus && args.output, "Use --corpus DIR --output FILE.json");
const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const corpus = resolve(args.corpus), output = resolve(args.output);
const mode = args.mode || "recovery", keyMode = args.keys || "known", budgetMs = Number(args["budget-ms"] || 60000);
assert.ok(["sync", "recovery"].includes(mode) && ["known", "none"].includes(keyMode) && budgetMs > 0 && budgetMs <= 60000);
const hash = data => createHash("sha256").update(data).digest("hex");
const bytes = await readFile(join(corpus, "manifest.json")), manifest = JSON.parse(bytes);
const cases = manifest.cases.filter(c => (!args.filter || c.id.includes(args.filter)) &&
  (args["present-only"] !== "true" || c.qrExpectedPresent));
assert.ok(cases.length, "No selected fixtures");
await mkdir(dirname(output), { recursive: true });
const transport = createHttpServer();
const server = await createServer({ root: frontend, configFile: false,
  server: { middlewareMode: true, hmr: { server: transport } }, logLevel: "error" });
const { verifyQRedSeals } = await server.ssrLoadModule("/src/qredVerifier.js");
const { qrPayloadBytes } = await server.ssrLoadModule("/src/sealFormat.js");
assert.equal(typeof qrPayloadBytes, "function", "Missing payload-scoring implementation");
const report = { version: 1, mode, keyMode, budgetMs, corpusManifestSha256: hash(bytes),
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
  scope: "Independent original-pixel QR recovery; supplied public key only; expected payload enters posthoc scoring. Desktop Node worker, external watchdog=allowance+2s; not phone/browser timing.",
  selected: cases.length, complete: false, cases: [] };
let worker = null, serial = 0;
async function ready() {
  if (worker) return;
  worker = new Worker(new URL("./qrReplayWorker.mjs", import.meta.url), { workerData: { frontend } });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Worker initialization exceeded 30 seconds")), 30000);
    worker.once("message", data => {
      clearTimeout(timer);
      if (!data.ready) { reject(new Error("Worker did not initialize")); return; }
      if (report.sourceFingerprint && report.sourceFingerprint !== data.sourceFingerprint) {
        reject(new Error("Recovery source changed between workers")); return;
      }
      report.sourceFingerprint = data.sourceFingerprint; report.sourceFiles = data.sourceFiles; resolve();
    });
    worker.once("error", error => { clearTimeout(timer); reject(error); });
  });
}
async function recognize(image, publicKey) {
  await ready();
  const current = worker, requestId = ++serial;
  return new Promise(resolve => {
    let finished = false;
    const finish = result => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      current.removeListener("message", onMessage); current.removeListener("error", onError);
      resolve(result);
    };
    const onMessage = message => { if (message.requestId === requestId) finish(message.result); };
    const onError = error => { worker = null; finish({ error: { name: "WorkerError", message: error.message } }); };
    const timer = setTimeout(() => {
      worker = null; void current.terminate();
      finish({ error: { name: "WatchdogTimeout", message: "Independent recovery watchdog expired" }, elapsedMs: budgetMs + 2000 });
    }, budgetMs + 2000);
    current.on("message", onMessage); current.once("error", onError);
    current.postMessage({ requestId, image, publicKey, budgetMs, mode }, [image.data.buffer]);
  });
}
const save = () => writeFile(output, JSON.stringify(report, null, 2) + "\n");
try {
  for (const fixture of cases) {
    const sourceBytes = await readFile(join(corpus, fixture.pngPath));
    assert.equal(hash(sourceBytes), fixture.imageSha256, `Changed PNG: ${fixture.id}`);
    const source = await loadImage(sourceBytes), canvas = createCanvas(source.width, source.height);
    canvas.getContext("2d").drawImage(source, 0, 0);
    const original = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const pixelSha256 = hash(original.data);
    assert.equal(pixelSha256, fixture.pixelSha256, `Changed decoded pixels: ${fixture.id}`);
    const expected = manifest.seals[fixture.sealId];
    const raw = await recognize({ width: source.width, height: source.height,
      data: new Uint8ClampedArray(original.data) }, keyMode === "known" ? expected.publicKey : "");
    canvas.width = canvas.height = 1;
    if (!raw.error) {
      assert.equal(raw.originalPixelsPreserved, true, `Recovery modified pixels: ${fixture.id}`);
      assert.equal(raw.sourceUnchanged, true, `Recovery source changed: ${fixture.id}`);
    }
    const action = raw.action, payloads = action?.status === "found" ? [action.text]
      : action?.status === "found-multiple" ? action.texts : [];
    const decoded = [];
    for (const text of payloads || []) {
      try {
        const payloadSha256 = hash(qrPayloadBytes(text)), verified = await verifyQRedSeals([text], expected.publicKey);
        decoded.push({ payloadSha256, exactExpectedPayload: payloadSha256 === expected.payloadSha256,
          status: verified.status, signatureValid: verified.status === "VALID", error: verified.error_message || null });
      } catch (error) { decoded.push({ status: "ERROR", exactExpectedPayload: false, signatureValid: false, error: error.message }); }
    }
    const validExactPayload = decoded.some(item => item.exactExpectedPayload && item.signatureValid);
    const { action: ignored, ...metrics } = raw;
    report.cases.push({ id: fixture.id, qrExpectedPresent: fixture.qrExpectedPresent, imageSha256: fixture.imageSha256,
      pixelSha256, ...metrics, status: action?.status || "error", decoded, recoveredPayloads: payloads, validExactPayload,
      withinBudget: validExactPayload && raw.elapsedMs < budgetMs });
    await save();
    console.log(JSON.stringify({ id: fixture.id, validExactPayload, rejected: raw.rejectedCandidates, ms: raw.elapsedMs }));
  }
  const present = report.cases.filter(c => c.qrExpectedPresent), costs = report.cases.map(c => c.elapsedMs).filter(Number.isFinite).sort((a, b) => a - b);
  report.complete = true;
  report.summary = { expectedPresent: present.length, recovered: present.filter(c => c.validExactPayload).length,
    recoveredWithinBudget: present.filter(c => c.withinBudget).length,
    errors: report.cases.filter(c => c.error).length,
    absentDecoded: report.cases.filter(c => !c.qrExpectedPresent && c.decoded.length).length,
    originalPixelsPreserved: report.cases.every(c => c.originalPixelsPreserved),
    medianMs: (costs[Math.floor((costs.length - 1) / 2)] + costs[Math.floor(costs.length / 2)]) / 2,
    p95Ms: costs[Math.ceil(costs.length * .95) - 1], maxMs: costs.at(-1) };
  await save(); console.log(JSON.stringify(report.summary));
} finally { if (worker) await worker.terminate(); await server.close(); }

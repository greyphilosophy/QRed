import { parentPort, workerData } from "node:worker_threads";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "vite";

const transport = createHttpServer();
const server = await createServer({ root: workerData.frontend, configFile: false,
  server: { middlewareMode: true, hmr: { server: transport } }, logLevel: "error" });
const { decodePhotoWithRecovery } = await server.ssrLoadModule("/src/qr/decodePhotoRecovery.js");
const { decodePhoto } = await server.ssrLoadModule("/src/qr/decodePhoto.js");
const hash = value => createHash("sha256").update(value).digest("hex");
const sourcePaths = [...new Set([...server.moduleGraph.idToModuleMap.keys()]
  .map(path => path.split("?")[0]).filter(path => path.startsWith(workerData.frontend + "/src/") && /\.(js|json)$/.test(path)))].sort();
const sourceFiles = await Promise.all(sourcePaths.map(async path => ({
  path: path.slice(workerData.frontend.length + 1), sha256: hash(await readFile(path)),
})));
const sourceFingerprint = hash(JSON.stringify(sourceFiles));

// Only pixels, an independently supplied verification key, and a public time
// allowance enter recovery. Expected payloads/text/positions stay in the parent.
parentPort.on("message", async ({ requestId, image, publicKey, budgetMs, mode }) => {
  const before = hash(image.data), stages = [], rejected = [];
  const started = performance.now();
  try {
    const options = { returnPayload: true, maxDurationMs: budgetMs,
      onStage: stage => stages.push(stage) };
    const action = mode === "sync" ? decodePhoto(image, options)
      : await decodePhotoWithRecovery(image, { ...options, publicKey,
        onRejectedCandidate: candidate => rejected.push(candidate.status) });
    const elapsedMs = performance.now() - started;
    const finalSources = await Promise.all(sourcePaths.map(async path => ({
      path: path.slice(workerData.frontend.length + 1), sha256: hash(await readFile(path)),
    })));
    parentPort.postMessage({ requestId, result: { action, elapsedMs,
      sourceUnchanged: hash(JSON.stringify(finalSources)) === sourceFingerprint,
      originalPixelsPreserved: hash(image.data) === before, inputPixelSha256: before,
      stages, rejectedCandidates: rejected.length, maxRssKiB: process.resourceUsage().maxRSS } });
  } catch (error) {
    parentPort.postMessage({ requestId, result: { error: { name: error.name, message: error.message },
      elapsedMs: performance.now() - started, originalPixelsPreserved: hash(image.data) === before,
      inputPixelSha256: before, stages, rejectedCandidates: rejected.length } });
  }
});
parentPort.postMessage({ ready: true, sourceFiles, sourceFingerprint });

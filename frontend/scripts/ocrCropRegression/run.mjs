#!/usr/bin/env node
/** Primary-only, real-pixel before/after regression. See README.md. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, appendFile, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { cpus, platform, arch } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createCanvas, loadImage, ImageData } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const candidateRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1];
  assert.ok(["--baseline", "--benchmark", "--corpus", "--output", "--filter"].includes(key) && value,
    "Use --baseline FRONTEND --benchmark SCRIPTS --corpus MANIFEST --output DIRECTORY [--filter ID]");
  args[key.slice(2)] = value;
}
for (const name of ["baseline", "benchmark", "corpus", "output"]) assert.ok(args[name], `Missing --${name}`);
const roots = { baseline: resolve(args.baseline), candidate: candidateRoot };
assert.notEqual(roots.baseline, roots.candidate, "Use two separate worktrees");
const benchmark = resolve(args.benchmark), manifestPath = resolve(args.corpus), output = resolve(args.output);
const { scoreCase, summarize } = await import(pathToFileURL(join(benchmark, "score.mjs")));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const versions = Object.fromEntries(["tesseract.js", "tesseract.js-core", "@tesseract.js-data/eng", "@napi-rs/canvas", "vite"]
  .map(name => [name, require(`${name}/package.json`).version]));
for (const [name, version] of [["tesseract.js", "6.0.1"], ["tesseract.js-core", "6.1.2"], ["@tesseract.js-data/eng", "1.0.0"]])
  assert.equal(versions[name], version, "Use QRed's pinned model/runtime, not system Tesseract");
const model = require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz");
const modelBytes = await readFile(model);
const manifestBytes = await readFile(manifestPath), manifest = JSON.parse(manifestBytes);
const fixtures = manifest.cases.filter(c => !args.filter || c.id.includes(args.filter));
assert.ok(fixtures.length, "No matching cases");
await mkdir(join(output, "raw"), { recursive: true });
await rm(join(output, "complete.json"), { force: true });
await writeFile(join(output, "records.jsonl"), "");
globalThis.document = { createElement: name => { assert.equal(name, "canvas"); return createCanvas(1, 1); } };
globalThis.ImageData = ImageData;
const pixels = canvas => Buffer.from(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data);

async function sourceState(root) {
  // HEAD alone cannot identify an uncommitted fix. Fingerprint every runtime
  // source and save the tracked patch; tests may still be edited independently.
  const files = [...new Set(git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src")
    .split("\0").filter(p => /\.(?:js|jsx|ts|tsx)$/u.test(p) && !/\.(?:test|spec)\./u.test(p)))].sort();
  const sources = [];
  for (const file of files) sources.push({ file, sha256: sha(await readFile(join(root, file))) });
  const patch = git(root, "diff", "--binary", "HEAD", "--", ...files);
  return { root, head: git(root, "rev-parse", "HEAD").trim(), runtimeSourceSha256: sha(JSON.stringify(sources)),
    runtimePatchSha256: sha(patch), patch, sources };
}

async function modules(root) {
  // An unlistened HTTP server prevents Vite's middleware websocket transport
  // from allocating a shared port. The benchmark opens no network listener.
  const transport = createHttpServer();
  const server = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: { server: transport } },
    define: { "import.meta.env.BASE_URL": '"/"' }, logLevel: "error" });
  try {
    const reader = await server.ssrLoadModule("/src/verifier/photoOcr.js");
    const comparison = await server.ssrLoadModule("/src/verifier/photoReading.js");
    return { ...reader, ...comparison, server };
  } catch (error) { await server.close(); throw error; }
}

function wordsFrom(data) {
  return (data.blocks || []).flatMap(b => (b.paragraphs || []).flatMap(p =>
    (p.lines || []).flatMap(l => (l.words || []).map(({ text, confidence, bbox }) => ({ text, confidence, bbox })))));
}

async function evaluate(api, fixture, canvas, arm) {
  const calls = [], initialization = [], terminations = [];
  const factory = async (language, mode) => {
    assert.equal(language, "eng"); assert.equal(mode, 1, "This regression must use only the existing LSTM engine");
    const begin = performance.now();
    const worker = await createWorker(language, mode, { langPath: dirname(model), cacheMethod: "none", errorHandler: () => {} });
    const nativeRecognize = worker.recognize.bind(worker), nativeSet = worker.setParameters.bind(worker);
    const nativeTerminate = worker.terminate.bind(worker);
    let parameters = {}, termination;
    worker.terminate = () => {
      if (!termination) { termination = nativeTerminate(); terminations.push(termination); }
      return termination;
    };
    worker.setParameters = async next => {
      assert.ok(Object.keys(next).every(k => ["tessedit_pageseg_mode", "thresholding_method", "thresholding_kfactor"].includes(k)),
        "Character lists, user words and recognition hints are forbidden");
      parameters = { ...parameters, ...next };
      return nativeSet(next);
    };
    worker.recognize = async (image, options, requested) => {
      assert.deepEqual(options, {});
      assert.deepEqual(requested, { text: true, blocks: true });
      const inputPixelSha256 = sha(pixels(image)), begin = performance.now();
      const png = image.toBuffer("image/png");
      const result = await nativeRecognize(png, options, requested);
      const recognitionMs = performance.now() - begin;
      assert.equal(sha(pixels(image)), inputPixelSha256, "Recognition mutated original pixels");
      calls.push({ index: calls.length + 1, width: image.width, height: image.height,
        pixels: image.width * image.height, inputPixelSha256, inputPngSha256: sha(png), parameters: { ...parameters },
        recognitionMs, text: result.data.text, confidence: result.data.confidence, words: wordsFrom(result.data) });
      return result;
    };
    initialization.push({ createWorkerMs: performance.now() - begin });
    return worker;
  };
  const reader = api.createPhotoOcrReader(factory, input => {
    const copy = createCanvas(input.width, input.height);
    copy.getContext("2d").drawImage(input, 0, 0);
    return { canvas: copy, codes: [], corners: fixture.corners };
  });
  try {
    const prep = performance.now(); await reader.prepare();
    const prepareMs = performance.now() - prep, begin = performance.now();
    const reading = await reader.read(canvas, () => {}, { text: fixture.expected, evidence: fixture.evidence, pageNumber: 1 });
    const pipelineMs = performance.now() - begin;
    const comparison = api.comparePageReading(fixture.expected, reading, canvas, fixture.evidence, { pageNumber: 1 });
    const emptyCropFallbacks = calls.flatMap((call, i) => {
      const previous = calls[i - 1];
      return previous && previous.words.length === 0 && previous.parameters.tessedit_pageseg_mode === "7"
        && previous.parameters.thresholding_kfactor === "0.34" && call.parameters.thresholding_kfactor === "0.2"
        && previous.inputPixelSha256 === call.inputPixelSha256 ? [{ index: call.index, pixels: call.pixels,
          inputPixelSha256: call.inputPixelSha256, text: call.text, recognitionMs: call.recognitionMs }] : [];
    });
    const metric = { ...scoreCase(fixture, comparison, reading), arm, prepareMs, pipelineMs,
      recognitionMs: calls.reduce((sum, call) => sum + call.recognitionMs, 0), recognitionCalls: calls.length,
      emptyCropFallbacks: emptyCropFallbacks.length, fallbackPixels: emptyCropFallbacks.reduce((sum, call) => sum + call.pixels, 0),
      fallbackRecognitionMs: emptyCropFallbacks.reduce((sum, call) => sum + call.recognitionMs, 0) };
    await writeFile(join(output, "raw", `${fixture.id}__${arm}.json`),
      JSON.stringify({ metric, reading, comparison, initialization, calls, emptyCropFallbacks }, null, 2));
    await appendFile(join(output, "records.jsonl"), JSON.stringify(metric) + "\n");
    return metric;
  } finally {
    reader.dispose();
    await Promise.allSettled(terminations);
  }
}

const stats = input => {
  const a = input.filter(Number.isFinite).sort((x, y) => x - y), middle = Math.floor(a.length / 2);
  return { count: a.length, min: a[0] ?? null, max: a.at(-1) ?? null,
    mean: a.length ? a.reduce((s, x) => s + x, 0) / a.length : null,
    median: a.length ? a.length % 2 ? a[middle] : (a[middle - 1] + a[middle]) / 2 : null,
    p95NearestRank: a[Math.max(0, Math.ceil(a.length * .95) - 1)] ?? null };
};
function summary(records) {
  const result = summarize(records), byCase = new Map();
  for (const row of records) {
    if (!byCase.has(row.caseId)) byCase.set(row.caseId, {});
    byCase.get(row.caseId)[row.arm] = row;
  }
  result.timing = Object.fromEntries(Object.keys(roots).map(arm => {
    const rows = records.filter(r => r.arm === arm);
    return [arm, Object.fromEntries(["prepareMs", "pipelineMs", "recognitionMs", "recognitionCalls", "emptyCropFallbacks", "fallbackPixels", "fallbackRecognitionMs"]
      .map(k => [k, stats(rows.map(r => r[k]))]))];
  }));
  result.paired = [...byCase].flatMap(([id, pair]) => {
    const a = pair.baseline, b = pair.candidate;
    return a && b ? [{ caseId: id, altered: a.altered,
      falseDifferenceDelta: b.falseSemanticDifferenceGroups - a.falseSemanticDifferenceGroups,
      uiReviewDelta: b.currentUiReviewUnits - a.currentUiReviewUnits, missedSitesDelta: b.missedSites - a.missedSites,
      characterEditsDelta: b.ocr.characterEdits - a.ocr.characterEdits,
      recognitionMsDelta: b.recognitionMs - a.recognitionMs, pipelineMsDelta: b.pipelineMs - a.pipelineMs,
      recognitionCallsDelta: b.recognitionCalls - a.recognitionCalls, fallbackCalls: b.emptyCropFallbacks }] : [];
  });
  result.pairedTiming = Object.fromEntries(["recognitionMsDelta", "pipelineMsDelta"]
    .map(k => [k, stats(result.paired.map(r => r[k]))]));
  return result;
}

const sources = {}, apis = {}, records = [];
try {
  for (const [arm, root] of Object.entries(roots)) {
    sources[arm] = await sourceState(root);
    await writeFile(join(output, `${arm}-runtime.patch`), sources[arm].patch);
    if (arm === "baseline") {
      assert.equal(sources[arm].head, "cadb5c0373d2861bee78d75a0f56c77e47087b8c");
      assert.equal(sources[arm].patch, "", "The baseline runtime must be unmodified");
    }
    apis[arm] = await modules(root);
  }
  const metadata = { timestamp: new Date().toISOString(), node: process.version, platform: platform(), arch: arch(),
    cpu: cpus()[0]?.model, logicalCpuCount: cpus().length, versions,
    model: { bytes: modelBytes.length, sha256: sha(modelBytes), family: "4.0.0_best_int", engineMode: 1 },
    manifestPath, manifestSha256: sha(manifestBytes), scorerPath: join(benchmark, "score.mjs"),
    scorerSha256: sha(await readFile(join(benchmark, "score.mjs"))), selectedCases: fixtures.map(f => f.id),
    sources: Object.fromEntries(Object.entries(sources).map(([arm, { patch, ...state }]) => [arm, state])),
    protocol: "Fresh primary worker for every arm/case. Baseline/candidate order alternates per case. No recognition hints; identical original pixels; scoring happens after recognition.",
    scope: "Production reader/retry/comparison with original-copy preparation bridge and borderless fixture geometry. QR search, desk detection, camera capture and native-file reload excluded. Reference layout may schedule crops; signed wording never enters the engine.",
    timingScope: "Single sequential Node/WASM run. Recognition includes PNG encoding and worker transport; initialization is separate. Not mobile/network measurements or a statistically stable speed claim.",
  };
  await writeFile(join(output, "metadata.json"), JSON.stringify(metadata, null, 2));
  for (const [index, fixture] of fixtures.entries()) {
    const bytes = await readFile(resolve(dirname(manifestPath), fixture.pngPath));
    assert.equal(sha(bytes), fixture.imageSha256, `Changed fixture ${fixture.id}`);
    const image = await loadImage(bytes), canvas = createCanvas(image.width, image.height);
    canvas.getContext("2d").drawImage(image, 0, 0);
    const original = sha(pixels(canvas));
    try {
      for (const arm of (index % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"])) {
        records.push(await evaluate(apis[arm], fixture, canvas, arm));
        assert.equal(sha(pixels(canvas)), original, `Source mutated by ${arm}`);
      }
    } finally { canvas.width = canvas.height = 0; }
    await writeFile(join(output, "summary.json"), JSON.stringify(summary(records), null, 2));
    console.log(JSON.stringify({ completed: fixture.id, evaluations: records.length, cases: fixtures.length }));
  }
  for (const [arm, root] of Object.entries(roots))
    assert.equal((await sourceState(root)).runtimeSourceSha256, sources[arm].runtimeSourceSha256, `${arm} runtime changed during this run`);
  await writeFile(join(output, "complete.json"), JSON.stringify({ finished: new Date().toISOString(), cases: fixtures.length,
    evaluations: records.length, productionSourcesUnchangedDuringRun: true }, null, 2));
  console.log(JSON.stringify({ output, complete: true, evaluations: records.length }));
} finally { await Promise.allSettled(Object.values(apis).map(api => api.server.close())); }

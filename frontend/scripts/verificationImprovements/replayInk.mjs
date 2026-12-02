#!/usr/bin/env node
/** Original-pixel, post-OCR replay of the bounded production ink detector. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const validBox = b => b && [b.x0, b.y0, b.x1, b.y1].every(Number.isFinite) && b.x1 > b.x0 && b.y1 > b.y0;
const area = b => (b.x1 - b.x0) * (b.y1 - b.y0);
const pairKey = f => JSON.stringify([f.cohort, f.template, f.condition, f.watermarkBlack, f.profile]);
const isAltered = f => f.altered ?? Boolean(f.edits?.length);
const sum = (rows, fn) => rows.reduce((total, row) => total + fn(row), 0);

// Frozen posthoc policy, also used in candidate-audit.py. Broad page warnings
// and tiny incidental overlaps receive no alteration-location credit.
export function localizes(box, edit) {
  if (!validBox(box) || !validBox(edit)) return false;
  const overlap = Math.max(0, Math.min(box.x1, edit.x1) - Math.max(box.x0, edit.x0))
    * Math.max(0, Math.min(box.y1, edit.y1) - Math.max(box.y0, edit.y0));
  return overlap >= .25 * area(edit) && area(box) <= 6 * area(edit)
    && box.x1 - box.x0 <= Math.max(3 * (edit.x1 - edit.x0), 60)
    && box.y1 - box.y0 <= Math.max(3 * (edit.y1 - edit.y0), 64);
}

export function remainingAllowance(metric, full) {
  const missing = ["textRetryPixels", "textRetryElapsedMs"].filter(key => !Number.isFinite(metric?.[key]) || metric[key] < 0);
  if (Number.isFinite(metric?.textRetryPixels) && !Number.isSafeInteger(metric.textRetryPixels)) missing.push("textRetryPixels:not-integer");
  return missing.length ? { evaluated: false, missingMetrics: missing } : {
    evaluated: true, maxPixels: Math.max(0, full.maxPixels - metric.textRetryPixels),
    timeBudgetMs: Math.max(0, full.timeBudgetMs - metric.textRetryElapsedMs),
    priorRetryPixels: metric.textRetryPixels, priorRetryElapsedMs: metric.textRetryElapsedMs,
  };
}

function describe(values) {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y), n = a.length;
  return n ? { count: n, minimum: a[0], median: (a[Math.floor((n - 1) / 2)] + a[Math.floor(n / 2)]) / 2,
    p95: a[Math.ceil(n * .95) - 1], maximum: a.at(-1), mean: sum(a, x => x) / n, total: sum(a, x => x) } : { count: 0 };
}

function selfTest() {
  const b = { x0: 100, y0: 200, x1: 400, y1: 230 };
  assert.equal(localizes({ x0: 90, y0: 190, x1: 410, y1: 240 }, b), true);
  assert.equal(localizes({ ...b, x1: 175 }, b), true);
  assert.equal(localizes({ ...b, x1: 174 }, b), false);
  assert.equal(localizes({ x0: 0, y0: 0, x1: 1200, y1: 1600 }, b), false);
  assert.equal(localizes({ x0: 399, y0: 200, x1: 410, y1: 210 }, b), false);
  assert.equal(localizes(null, b), false);
  const full = { maxPixels: 2500000, timeBudgetMs: 3000 };
  assert.deepEqual(remainingAllowance({ textRetryPixels: 200000, textRetryElapsedMs: 250 }, full),
    { evaluated: true, maxPixels: 2300000, timeBudgetMs: 2750, priorRetryPixels: 200000, priorRetryElapsedMs: 250 });
  assert.equal(remainingAllowance({}, full).evaluated, false);
  assert.equal(remainingAllowance({ textRetryPixels: 0, textRetryElapsedMs: NaN }, full).evaluated, false);
  assert.equal(remainingAllowance({ textRetryPixels: 0, textRetryElapsedMs: 3100 }, full).timeBudgetMs, 0);
  console.log("10 localization and residual-budget safeguards passed; no image processing performed.");
}

function copyPixels(original, box) {
  assert.ok(validBox(box) && Object.values(box).every(Number.isInteger));
  assert.ok(box.x0 >= 0 && box.y0 >= 0 && box.x1 <= original.width && box.y1 <= original.height);
  const width = box.x1 - box.x0, height = box.y1 - box.y0, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = ((box.y0 + y) * original.width + box.x0) * 4;
    data.set(original.data.subarray(start, start + width * 4), y * width * 4);
  }
  return { width, height, data };
}

function candidateSignature(regions, boxesOnly = false) {
  return JSON.stringify(regions.map(r => boxesOnly ? r.bbox : { bbox: r.bbox, ink: r.ink, glyphs: r.glyphs, inkHeight: r.inkHeight })
    .map(value => JSON.stringify(value)).sort());
}

async function sourceSnapshot(frontend, script) {
  const files = [];
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (/\.(?:js|jsx|ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) files.push(file);
    }
  }
  await walk(join(frontend, "src"));
  files.push(script, join(frontend, "package.json"), join(frontend, "package-lock.json"));
  const rows = [];
  for (const file of files.sort()) rows.push({ path: relative(frontend, file), sha256: hash(await readFile(file)) });
  return { files: rows, sha256: hash(JSON.stringify(rows)) };
}

// The detector receives no fixture, reference, recognized string, or label.
// Ground truth is accessed only after both independent policies have finished.
function runPolicy(original, observations, allowance, api) {
  if (!allowance.evaluated) return { evaluated: false, allowance, result: { regions: [], complete: false, reason: "missing-budget-metrics" } };
  const started = performance.now(), deadline = started + allowance.timeBudgetMs;
  const plan = api.planInkDiscovery({ width: original.width, height: original.height }, observations, { maxPixels: allowance.maxPixels });
  const planningMs = performance.now() - started, rows = [], tiles = [];
  let next = 0, stopReason, copyMs = 0, inspectMs = 0, integrityMs = 0, peakTilePixels = 0, peakTileTypedArrayBytes = 0;
  const allocating = performance.now();
  const workspace = plan.tiles.length && allowance.timeBudgetMs > 0 ? api.createInkDiscoveryWorkspace(
    Math.max(...plan.tiles.map(tile => tile.pixels)),
    Math.max(...plan.tiles.flatMap(tile => [tile.box.x1 - tile.box.x0, tile.box.y1 - tile.box.y0]))) : null;
  const workspaceAllocationMs = performance.now() - allocating;
  const scratchTypedArrayBytes = workspace ? sum(Object.values(workspace), array => array.byteLength) : 0;
  if (allowance.timeBudgetMs <= 0) stopReason = "deadline";
  while (!stopReason && plan.tiles.length) {
    if (performance.now() >= deadline) { stopReason = "deadline"; break; }
    if (next >= plan.tiles.length) break;
    const tile = plan.tiles[next++], copying = performance.now(), image = copyPixels(original, tile.box);
    copyMs += performance.now() - copying;
    peakTilePixels = Math.max(peakTilePixels, tile.pixels);
    peakTileTypedArrayBytes = Math.max(peakTileTypedArrayBytes, scratchTypedArrayBytes + tile.pixels * 4);
    let checking = performance.now();
    const pixelSha256 = hash(image.data); integrityMs += performance.now() - checking;
    let row;
    if (performance.now() >= deadline) {
      row = { index: tile.index, regions: [], complete: false, reason: "deadline", processedPixels: tile.pixels, scannedPixels: 0 };
    } else {
      const inspecting = performance.now();
      row = api.inspectInkTile(image, tile, plan, { deadline, workspace });
      inspectMs += performance.now() - inspecting;
    }
    checking = performance.now();
    assert.equal(hash(image.data), pixelSha256, "Tile inspector changed original pixels");
    integrityMs += performance.now() - checking;
    image.data.fill(0);
    rows.push(row); tiles.push({ ...tile, inputPixelSha256: pixelSha256, result: row });
    if (!row.complete) stopReason = row.reason || "incomplete";
  }
  const result = api.finishInkDiscovery(plan, rows, stopReason), elapsedMs = performance.now() - started;
  assert.ok(result.coverage.processedPixels <= allowance.maxPixels, "Shared processed-pixel allowance exceeded");
  assert.ok(result.regions.length <= api.INK_DISCOVERY_LIMITS.maxRegions);
  assert.ok(peakTilePixels <= api.INK_DISCOVERY_LIMITS.maxTilePixels);
  return { evaluated: true, allowance, result, timing: { planningMs, workspaceAllocationMs, tileCopyMs: copyMs, inspectMs,
    tileIntegrityMs: integrityMs, elapsedMs, deadlineOverrunMs: Math.max(0, elapsedMs - allowance.timeBudgetMs) },
    resources: { peakTilePixels, peakTileTypedArrayBytes, scratchTypedArrayBytes,
      typedArrayScope: "RGBA tile + three byte arrays + int32 flood queue + line deque; excludes JS objects, retained original frame, PNG decoding, engine/runtime, and browser costs" },
    plan: { glyphHeight: plan.glyphHeight, kernel: plan.kernel, horizontal: plan.horizontal, pad: plan.pad,
      halo: plan.halo, reason: plan.reason || null, plannedTiles: plan.tiles.length,
      plannedProcessedPixels: sum(plan.tiles, tile => tile.pixels) }, tiles };
}

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i];
  if (key === "--self-test") { args.selfTest = true; continue; }
  assert.ok(["--frontend", "--corpus", "--baseline", "--previous", "--paired-audit", "--output", "--filter"].includes(key)
    && process.argv[i + 1], "Use --corpus DIR --baseline DIR --previous FILE --paired-audit FILE --output DIR [--frontend DIR] [--filter ID]");
  args[key.slice(2)] = process.argv[++i];
}
if (args.selfTest) { selfTest(); process.exit(0); }
for (const key of ["corpus", "baseline", "previous", "paired-audit", "output"]) assert.ok(args[key], `Missing --${key}`);
const ownFile = fileURLToPath(import.meta.url), frontend = resolve(args.frontend || join(dirname(ownFile), "../.."));
const corpus = resolve(args.corpus), baselineDir = resolve(args.baseline), output = resolve(args.output);
const require = createRequire(join(frontend, "package.json"));
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const before = await sourceSnapshot(frontend, ownFile);
const api = await import(pathToFileURL(join(frontend, "src/verifier/inkDiscovery.js")));
const { createReviewItems } = await import(pathToFileURL(join(frontend, "src/verifier/reviewFindings.js")));
const retrySource = await readFile(join(frontend, "src/verifier/photoOcrRetry.js"), "utf8");
const budgetConstant = name => {
  const match = new RegExp(`export const ${name} = ([0-9_]+);`).exec(retrySource);
  assert.ok(match, `Cannot read production budget constant ${name}`); return Number(match[1].replaceAll("_", ""));
};
const fullAllowance = { evaluated: true, maxPixels: budgetConstant("TEXT_RETRY_PIXELS"), timeBudgetMs: budgetConstant("TEXT_RETRY_MS") };
assert.equal(fullAllowance.maxPixels, api.INK_DISCOVERY_LIMITS.maxPixels);
assert.equal(fullAllowance.timeBudgetMs, api.INK_DISCOVERY_LIMITS.maxMs);
const manifestBytes = await readFile(join(corpus, "manifest.json")), manifest = JSON.parse(manifestBytes);
const previousBytes = await readFile(resolve(args.previous)), previous = JSON.parse(previousBytes);
const auditBytes = await readFile(resolve(args["paired-audit"])), audit = JSON.parse(auditBytes);
const baselineMetadataBytes = await readFile(join(baselineDir, "metadata.json")), baselineMetadata = JSON.parse(baselineMetadataBytes);
for (const digest of [previous.metadata.manifestSha256, audit.inputs.manifestSha256, baselineMetadata.manifestSha256])
  assert.equal(digest, hash(manifestBytes), "Input manifest mismatch");
assert.equal(previous.metadata.basisArm, "primary-fix-pipeline");
assert.equal(previous.complete, true, "Frozen discovery is incomplete");
assert.ok(audit.inputs.runs.some(run => run.metadataSha256 === hash(baselineMetadataBytes)), "Audit does not cover this baseline metadata");
const frozen = new Map(previous.cases.map(row => [row.id, row]));
const audited = new Map(audit.cases.filter(row => row.arm === "primary-fix-pipeline").map(row => [row.caseId, row]));
const controls = new Map();
for (const fixture of manifest.cases.filter(f => !isAltered(f))) {
  assert.ok(!controls.has(pairKey(fixture)), "Duplicate paired control"); controls.set(pairKey(fixture), fixture);
}
const selected = new Set(manifest.cases.filter(f => !args.filter || f.id.includes(args.filter)).map(f => f.id));
assert.ok(selected.size, "No selected fixtures");
for (const fixture of manifest.cases.filter(f => selected.has(f.id) && isAltered(f))) {
  const control = controls.get(pairKey(fixture)); assert.ok(control, "Missing paired control"); selected.add(control.id);
}
const fixtures = manifest.cases.filter(f => selected.has(f.id));
await mkdir(output, { recursive: true });
const recordsPath = join(output, "records.jsonl");
await writeFile(recordsPath, "");
let head = null;
try { head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: frontend, encoding: "utf8" }).trim(); } catch { /* Source hashes remain authoritative. */ }
const metadata = { version: 1, generated: new Date().toISOString(), baseCommit: head,
  scriptSha256: hash(await readFile(ownFile)), sourceBefore: before, selectedCases: fixtures.map(f => f.id),
  completeCorpus: fixtures.length === manifest.cases.length,
  inputs: { corpus, baseline: baselineDir, previous: resolve(args.previous), pairedAudit: resolve(args["paired-audit"]),
    manifestSha256: hash(manifestBytes), previousSha256: hash(previousBytes), pairedAuditSha256: hash(auditBytes),
    baselineMetadataSha256: hash(baselineMetadataBytes), baselineModelSha256: baselineMetadata.modelSha256 },
  runtime: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
    canvas: require("@napi-rs/canvas/package.json").version }, limits: api.INK_DISCOVERY_LIMITS, fullAllowance,
  scope: ["Post-OCR detector replay; zero recognition calls and no transcript changes.",
    "Detector inputs are original RGBA pixels plus observed word boxes/confidences only; no recognized or signed wording/layout/edit location.",
    "Separate standalone and shared-residual policies execute independently with alternating per-case order; no result reuse or threshold retuning. Each policy reuses one bounded workspace across its tiles, matching the worker lifecycle.",
    "Shared allowance is reconstructed from saved prior retry timing/pixels; it is not a new end-to-end production run.",
    "The reconstructed allowance excludes new source-file reopening, browser worker startup/transfer, and post-retry comparison overhead.",
    "Actual elapsed deadline covers planning, original tile copying, inspection, and conservative per-tile integrity hashing; source decode and final scoring are outside it.",
    "Direct Node API timings and typed-array bounds are not phone/browser latency, marginal process memory, battery, or thermal measurements.",
    "Incomplete-page cards affect workload/silent-page accounting only, never alteration-site coverage."],
  baselineRecognitionProvenance: { modelSha256: baselineMetadata.modelSha256, versions: baselineMetadata.versions,
    runtimeSources: baselineMetadata.sources || baselineMetadata.runtimes || null } };
await writeFile(join(output, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n");
const records = [], inputRows = new Map(), processStarted = performance.now();
let completed = false;
try {
  for (const [index, fixture] of fixtures.entries()) {
    const frozenRow = frozen.get(fixture.id), auditRow = audited.get(fixture.id);
    assert.ok(frozenRow && auditRow, `Missing frozen/audited baseline: ${fixture.id}`);
    const baselineBytes = await readFile(join(baselineDir, "raw", `${fixture.id}__primary-fix-pipeline.json`));
    const baselineSha256 = hash(baselineBytes), baseline = JSON.parse(baselineBytes);
    assert.equal(baselineSha256, frozenRow.baselineSha256); assert.equal(baselineSha256, auditRow.sourceSha256);
    assert.equal(baseline.metric.caseId, fixture.id); assert.equal(baseline.metric.arm, "primary-fix-pipeline");
    assert.equal(baseline.metric.falseSemanticDifferenceGroups, auditRow.falseSemanticDifferenceGroups);
    assert.equal(baseline.metric.currentUiReviewUnits, auditRow.currentUiReviewUnits);
    assert.equal(createReviewItems(baseline.comparison).length, baseline.metric.currentUiReviewUnits, "Baseline UI accounting changed");
    const sourceBytes = await readFile(join(corpus, fixture.pngPath));
    assert.equal(hash(sourceBytes), fixture.imageSha256); assert.equal(frozenRow.imageSha256, fixture.imageSha256);
    const image = await loadImage(sourceBytes), canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const original = context.getImageData(0, 0, canvas.width, canvas.height);
    assert.equal(original.width, fixture.width); assert.equal(original.height, fixture.height);
    assert.equal(hash(original.data), fixture.pixelSha256, `Changed decoded original pixels: ${fixture.id}`);
    canvas.width = canvas.height = 1;
    const observations = baseline.reading.words.map(word => ({ confidence: word.confidence,
      ...(word.bbox ? { bbox: { x0: word.bbox.x0, y0: word.bbox.y0, x1: word.bbox.x1, y1: word.bbox.y1 } } : {}) }));
    const observationSha256 = hash(JSON.stringify(observations)), readingSha256 = hash(JSON.stringify(baseline.reading));
    const previousRegions = frozenRow.candidates || [];
    for (const region of previousRegions) {
      const crop = copyPixels(original, region.bbox);
      assert.equal(hash(crop.data), region.inputPixelSha256, `Frozen crop no longer uses source pixels: ${fixture.id}`);
      crop.data.fill(0);
    }
    const allowances = { standalone: fullAllowance, shared: remainingAllowance(baseline.metric, fullAllowance) }, policies = {};
    const policyOrder = index % 2 ? ["shared", "standalone"] : ["standalone", "shared"];
    for (const name of policyOrder) {
      const policy = runPolicy(original, observations, allowances[name], api);
      assert.equal(hash(original.data), fixture.pixelSha256, `Detector changed retained pixels: ${fixture.id}`);
      assert.equal(hash(JSON.stringify(observations)), observationSha256, "Detector changed observed geometry");
      policy.result.regions = policy.result.regions.map(region => {
        const crop = copyPixels(original, region.bbox), inputPixelSha256 = hash(crop.data); crop.data.fill(0);
        return { ...region, inputPixelSha256 };
      });
      policy.frozenComparison = { previousCandidateCount: previousRegions.length,
        exactCandidateGeometryAndInk: candidateSignature(policy.result.regions) === candidateSignature(previousRegions),
        exactCandidateBoxes: candidateSignature(policy.result.regions, true) === candidateSignature(previousRegions, true) };
      // UI workload is scored after discovery, retaining every baseline finding.
      const comparison = { ...baseline.comparison, inkInspection: policy.result };
      policy.review = { baselineCards: baseline.metric.currentUiReviewUnits,
        localizedInspectionCards: policy.result.regions.length, incompletePageCards: policy.result.complete ? 0 : 1,
        combinedCardsWithoutDeduplication: baseline.metric.currentUiReviewUnits + policy.result.regions.length + (policy.result.complete ? 0 : 1),
        actualUiCards: createReviewItems(comparison).length,
        requiresReview: Boolean(baseline.metric.pageRequiresReview || policy.result.regions.length || !policy.result.complete) };
      policies[name] = policy;
    }
    assert.equal(hash(JSON.stringify(baseline.reading)), readingSha256, "Replay changed the saved transcript");
    const record = { id: fixture.id, cohort: fixture.cohort, template: fixture.template, condition: fixture.condition,
      profile: fixture.profile, watermarkBlack: fixture.watermarkBlack, additionBlack: fixture.additionBlack,
      altered: isAltered(fixture), imageSha256: fixture.imageSha256, pixelSha256: fixture.pixelSha256,
      baselineSha256, readingSha256, observationSha256, originalPixelsPreserved: true, transcriptPreserved: true,
      policyOrder, baseline: { falseSemanticDifferenceGroups: baseline.metric.falseSemanticDifferenceGroups,
        reviewCards: baseline.metric.currentUiReviewUnits, requiresReview: baseline.metric.pageRequiresReview,
        silentlyAcceptedAlteredPage: baseline.metric.silentlyAcceptedAlteredPage, missedSites: baseline.metric.missedSites },
      previousRegions, policies };
    records.push(record); inputRows.set(fixture.id, { fixture, baseline, audit: auditRow, record });
    await appendFile(recordsPath, JSON.stringify(record) + "\n");
    original.data.fill(0);
    console.log(JSON.stringify({ id: fixture.id, standalone: { regions: policies.standalone.result.regions.length,
      complete: policies.standalone.result.complete, ms: policies.standalone.timing?.elapsedMs },
    shared: { regions: policies.shared.result.regions.length, complete: policies.shared.result.complete, ms: policies.shared.timing?.elapsedMs } }));
  }
  // Pair/control truth is consulted only after every detector invocation.
  for (const { fixture, baseline, audit: auditRow, record } of inputRows.values()) {
    if (!isAltered(fixture)) continue;
    const control = inputRows.get(controls.get(pairKey(fixture)).id); assert.ok(control, "Paired control not evaluated");
    assert.equal(control.record.baselineSha256, auditRow.controlSourceSha256);
    assert.equal(control.fixture.expected, fixture.expected); assert.deepEqual(control.fixture.evidence, fixture.evidence);
    assert.deepEqual(control.fixture.transform, fixture.transform);
    assert.equal(auditRow.sites.length, fixture.edits.length); assert.equal(baseline.metric.editResults.length, fixture.edits.length);
    for (const name of ["standalone", "shared"]) {
      const policy = record.policies[name], controlPolicy = control.record.policies[name];
      policy.pairedControlId = control.fixture.id;
      policy.editResults = fixture.edits.map((edit, i) => {
        assert.equal(auditRow.sites[i].actual.detected, baseline.metric.editResults[i].detected);
        assert.deepEqual(auditRow.sites[i].bbox, edit.bbox);
        const actual = policy.result.regions.some(r => localizes(r.bbox, edit.bbox));
        const controlCandidate = controlPolicy.result.regions.some(r => localizes(r.bbox, edit.bbox));
        const baselineFlag = auditRow.sites[i].actual.detected, controlBaseline = auditRow.sites[i].pairedControl.detected;
        const combined = actual || baselineFlag, controlCombined = controlCandidate || controlBaseline;
        const pairedEvaluated = policy.evaluated && controlPolicy.evaluated;
        return { id: edit.id, kind: edit.kind, bbox: edit.bbox, baselineFlag, candidateLocalizesSite: actual,
          combinedFlaggedSite: combined, sameSiteControlCandidate: controlCandidate, sameSiteControlBaseline: controlBaseline,
          pairedEvaluated, newCombinedFlaggedSiteVsControl: pairedEvaluated ? combined && !controlCombined : null,
          newlyRescuedBaselineMissedSiteVsControl: pairedEvaluated ? actual && !baselineFlag && !controlCombined : null,
          previousCandidateLocalizesSite: record.previousRegions.some(r => localizes(r.bbox, edit.bbox)) };
      });
    }
  }
  const summary = {};
  for (const name of ["standalone", "shared"]) {
    const all = records.map(r => ({ ...r, policy: r.policies[name] })), evaluated = all.filter(r => r.policy.evaluated);
    const unchanged = evaluated.filter(r => !r.altered), altered = evaluated.filter(r => r.altered);
    const sites = altered.flatMap(r => r.policy.editResults), paired = sites.filter(s => s.pairedEvaluated);
    const reasons = {};
    for (const row of evaluated.filter(r => !r.policy.result.complete)) {
      const reason = row.policy.result.reason || "incomplete"; reasons[reason] = (reasons[reason] || 0) + 1;
    }
    summary[name] = { selectedCases: all.length, evaluatedCases: evaluated.length,
      missingBudgetMetricCases: all.filter(r => !r.policy.evaluated).map(r => ({ id: r.id, missing: r.policy.allowance.missingMetrics })),
      completeInspections: evaluated.filter(r => r.policy.result.complete).length,
      partialInspections: evaluated.filter(r => !r.policy.result.complete).length, incompleteReasons: reasons,
      candidateRegions: sum(evaluated, r => r.policy.result.regions.length),
      pagesWithCandidates: evaluated.filter(r => r.policy.result.regions.length).length,
      unchanged: { cases: unchanged.length, baselineFalseTextDifferenceGroups: sum(unchanged, r => r.baseline.falseSemanticDifferenceGroups),
        baselineReviewCards: sum(unchanged, r => r.baseline.reviewCards), extraLocalizedInspectionCards: sum(unchanged, r => r.policy.result.regions.length),
        incompletePageCards: sum(unchanged, r => r.policy.review.incompletePageCards),
        combinedReviewCardsWithoutDeduplication: sum(unchanged, r => r.policy.review.combinedCardsWithoutDeduplication),
        actualUiCards: sum(unchanged, r => r.policy.review.actualUiCards),
        baselinePagesRequiringReview: unchanged.filter(r => r.baseline.requiresReview).length,
        combinedPagesRequiringReview: unchanged.filter(r => r.policy.review.requiresReview).length,
        newlyReviewedPages: unchanged.filter(r => !r.baseline.requiresReview && r.policy.review.requiresReview).length },
      altered: { cases: altered.length, sites: sites.length, baselineFlags: sites.filter(s => s.baselineFlag).length,
        candidateLocalizedSites: sites.filter(s => s.candidateLocalizesSite).length,
        combinedFlaggedSites: sites.filter(s => s.combinedFlaggedSite).length, combinedMissedSites: sites.filter(s => !s.combinedFlaggedSite).length,
        pairedEvaluatedSites: paired.length, pairedNewCombinedFlags: paired.filter(s => s.newCombinedFlaggedSiteVsControl).length,
        pairedNewlyRescuedBaselineMisses: paired.filter(s => s.newlyRescuedBaselineMissedSiteVsControl).length,
        baselineSilentPages: altered.filter(r => r.baseline.silentlyAcceptedAlteredPage).length,
        combinedPagesWithoutAnyReview: altered.filter(r => !r.policy.review.requiresReview).length,
        missedCaseIds: altered.filter(r => r.policy.editResults.some(s => !s.combinedFlaggedSite)).map(r => r.id) },
      previousFrozen: { exactGeometryAndInkCases: evaluated.filter(r => r.policy.frozenComparison.exactCandidateGeometryAndInk).length,
        exactBoxCases: evaluated.filter(r => r.policy.frozenComparison.exactCandidateBoxes).length,
        changedCaseIds: evaluated.filter(r => !r.policy.frozenComparison.exactCandidateBoxes).map(r => r.id) },
      timing: Object.fromEntries(["planningMs", "workspaceAllocationMs", "tileCopyMs", "inspectMs", "tileIntegrityMs", "elapsedMs", "deadlineOverrunMs"]
        .map(key => [key, describe(evaluated.map(r => r.policy.timing[key]))])),
      resources: { processedPixels: describe(evaluated.map(r => r.policy.result.coverage.processedPixels)),
        inspectedCorePixels: describe(evaluated.map(r => r.policy.result.coverage.scannedPixels)),
        peakTilePixels: Math.max(0, ...evaluated.map(r => r.policy.resources.peakTilePixels)),
        peakTileTypedArrayBytes: Math.max(0, ...evaluated.map(r => r.policy.resources.peakTileTypedArrayBytes)),
        maximumScratchTypedArrayBytes: Math.max(0, ...evaluated.map(r => r.policy.resources.scratchTypedArrayBytes)) } };
  }
  const after = await sourceSnapshot(frontend, ownFile);
  assert.equal(after.sha256, before.sha256, "Production source changed during detector replay");
  const resourceUsage = process.resourceUsage();
  const report = { metadata, complete: true, sourceAfter: after, runtimeSourceStable: true, originalPixelsPreserved: true,
    transcriptPreserved: true, recognitionCalls: 0, summary, records,
    process: { elapsedMs: performance.now() - processStarted, maxRssKiB: resourceUsage.maxRSS,
      scope: "Whole Node replay process, including native PNG decoding, retained original frames, audits, JIT and report data; not marginal browser/mobile detector RSS" } };
  await writeFile(join(output, "replay.json"), JSON.stringify(report, null, 2) + "\n");
  await writeFile(join(output, "summary.json"), JSON.stringify({ complete: true, selectedCases: records.length,
    sourceSha256: before.sha256, summary, process: report.process }, null, 2) + "\n");
  // Replace checkpoint rows with the final posthoc pairing fields.
  await writeFile(recordsPath, records.map(row => JSON.stringify(row)).join("\n") + "\n");
  completed = true;
  console.log(JSON.stringify({ complete: true, cases: records.length, summary }));
} finally {
  if (!completed) await writeFile(join(output, "incomplete.json"), JSON.stringify({ complete: false,
    completedCases: records.length, selectedCases: fixtures.length, sourceBefore: before.sha256 }, null, 2) + "\n");
}

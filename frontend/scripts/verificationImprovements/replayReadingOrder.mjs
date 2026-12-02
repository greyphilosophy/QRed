#!/usr/bin/env node
/** Reapply current retry/ordering policy to frozen independently read crops. No OCR. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = async path => { const bytes = await readFile(path); return { value: JSON.parse(bytes), sha256: hash(bytes) }; };
const ownPath = fileURLToPath(import.meta.url), args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  assert.ok(["--frontend", "--corpus", "--baseline", "--strict", "--scorer", "--previous", "--output", "--expect-cases"].includes(process.argv[i])
    && process.argv[i + 1], "Use --corpus DIR --baseline DIR --strict DIR --scorer FILE --output DIR [--previous FILE] [--frontend DIR] [--expect-cases 198]");
  args[process.argv[i].slice(2)] = process.argv[i + 1];
}
for (const key of ["corpus", "baseline", "strict", "scorer", "output"]) assert.ok(args[key], `Missing --${key}`);
const frontend = resolve(args.frontend || join(dirname(ownPath), "../.."));
const corpus = resolve(args.corpus), baselineDir = resolve(args.baseline), strictDir = resolve(args.strict);
const scorerPath = resolve(args.scorer), output = resolve(args.output), expectedCases = Number(args["expect-cases"] || 198);
assert.ok(Number.isSafeInteger(expectedCases) && expectedCases > 0);

async function snapshot() {
  const files = new Set([ownPath, scorerPath, join(frontend, "package.json"), join(frontend, "package-lock.json")]);
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (/\.(?:js|jsx|ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) files.add(file);
    }
  }
  await walk(join(frontend, "src"));
  // The frozen scorer imports its own review queue; fingerprint that dependency
  // tree too, while recording current UI card counts separately below.
  const scorerSources = resolve(dirname(scorerPath), "../../src");
  if (scorerSources !== join(frontend, "src")) await walk(scorerSources);
  const rows = [];
  for (const file of [...files].sort()) rows.push({ path: relative(frontend, file), sha256: hash(await readFile(file)) });
  return { files: rows, sha256: hash(JSON.stringify(rows)) };
}

const before = await snapshot();
const manifest = await json(join(corpus, "manifest.json"));
const baselineMetadata = await json(join(baselineDir, "metadata.json"));
const strictMetadata = await json(join(strictDir, "metadata.json"));
const strictComplete = await json(join(strictDir, "complete.json"));
const discovery = await json(join(strictDir, "discovery.json"));
const previous = args.previous ? await json(resolve(args.previous)) : null;
assert.equal(manifest.value.cases.length, expectedCases, "Wrong corpus count");
assert.equal(strictComplete.value.cases, expectedCases, "Incomplete frozen strict arm");
assert.equal(discovery.value.complete, true);
for (const row of [baselineMetadata.value, strictMetadata.value, discovery.value.metadata, previous?.value].filter(Boolean))
  assert.equal(row.manifestSha256, manifest.sha256, "Manifest identity mismatch");
assert.equal(strictMetadata.value.basisArm, "primary-fix-pipeline");
assert.equal(strictMetadata.value.strictArm, "primary-fix-plus-frozen-discovery");
const { scoreCase, summarize } = await import(pathToFileURL(scorerPath));
const transport = createHttpServer();
const server = await createServer({ root: frontend, configFile: false,
  server: { middlewareMode: true, hmr: { server: transport } }, logLevel: "error" });
let applyTextRetries, preferTextRetry, comparePageReading, createReviewItems;
try {
  ({ applyTextRetries, preferTextRetry } = await server.ssrLoadModule("/src/verifier/photoOcrRetry.js"));
  ({ comparePageReading } = await server.ssrLoadModule("/src/verifier/photoReading.js"));
  ({ createReviewItems } = await server.ssrLoadModule("/src/verifier/reviewFindings.js"));
} catch (error) { await server.close(); throw error; }
const previousById = new Map(previous?.value.records.map(row => [row.caseId, row]) || []);
const discoveryById = new Map(discovery.value.cases.map(row => [row.id, row]));
const metadata = { version: 1, generated: new Date().toISOString(), node: process.version, expectedCases,
  paths: { frontend, corpus, baseline: baselineDir, strict: strictDir, scorer: scorerPath, previous: args.previous ? resolve(args.previous) : null },
  manifestSha256: manifest.sha256, baselineMetadataSha256: baselineMetadata.sha256, strictMetadataSha256: strictMetadata.sha256,
  strictCompleteSha256: strictComplete.sha256, discoverySha256: discovery.sha256, previousSha256: previous?.sha256 || null,
  scriptSha256: hash(await readFile(ownPath)), scorerSha256: hash(await readFile(scorerPath)), sourceBefore: before,
  scope: "Post-recognition policy replay of the frozen strict crop-acceptance arm. No image decoding, detector execution or OCR calls. Saved original-pixel hashes are cross-checked; this does not newly validate RGBA bytes. Crop words/confidences/geometry are unchanged. Signed reference enters comparison only, never the geometric insertion helper. Frozen strict localization scoring is retained; current UI counts are recorded explicitly." };
await mkdir(output, { recursive: true });
await writeFile(join(output, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n");
await writeFile(join(output, "records.jsonl"), "");
const oldRows = [], rows = [], changes = [], readingChanges = [], previousChanges = [];
let complete = false;
try {
  for (const fixture of manifest.value.cases) {
    const base = await json(join(baselineDir, "raw", `${fixture.id}__${strictMetadata.value.basisArm}.json`));
    const strict = await json(join(strictDir, "raw", `${fixture.id}__${strictMetadata.value.strictArm}.json`));
    const source = discoveryById.get(fixture.id), saved = strict.value, baseline = base.value;
    assert.ok(source, `Missing discovery row ${fixture.id}`);
    assert.equal(saved.baselineSha256, base.sha256);
    assert.equal(source.baselineSha256, base.sha256);
    assert.equal(saved.discoveryRowSha256, hash(JSON.stringify(source)));
    assert.equal(saved.sourceImageSha256, fixture.imageSha256);
    assert.equal(saved.sourcePixelSha256, fixture.pixelSha256);
    assert.equal(saved.metric.caseId, fixture.id);
    assert.equal(saved.calls.length, (source.candidates || []).length);
    const unchangedInputs = hash(JSON.stringify([baseline.reading, saved.calls]));
    const replacements = saved.calls.map((call, index) => {
      assert.deepEqual(call.bbox, source.candidates[index].bbox);
      assert.equal(call.inputPixelSha256, source.candidates[index].inputPixelSha256);
      assert.equal(Boolean(call.validGeometry && preferTextRetry([], call.mappedWords)), call.acceptedBeforeReferenceComparison,
        "Frozen confidence acceptance changed");
      return { candidate: { indices: [], bbox: call.bbox, signedLine: false }, words: call.mappedWords };
    });
    const dimensions = { width: fixture.width, height: fixture.height };
    const compareWords = words => comparePageReading(fixture.expected, { ...baseline.reading, words },
      dimensions, fixture.evidence, { pageNumber: 1 });
    const applied = applyTextRetries(baseline.reading.words, replacements, compareWords);
    const reading = { ...baseline.reading, words: applied.words,
      retryReviews: [...(baseline.reading.retryReviews || []), ...applied.retryReviews],
      ...(applied.resolvedCrops.length ? { resolvedCrops: [...(baseline.reading.resolvedCrops || []), ...applied.resolvedCrops] } : {}) };
    const comparison = comparePageReading(fixture.expected, reading, dimensions, fixture.evidence, { pageNumber: 1 });
    let metric = { ...scoreCase(fixture, comparison, reading), arm: "safe-geometric-insertion" };
    const cards = createReviewItems(comparison).length;
    metric.currentUiReviewUnits = cards;
    metric.currentUiPageRequiresReview = cards > 0;
    // Compare the persisted record representation: JSON omits undefined fields
    // that may be present in the live scorer's finding objects.
    metric = JSON.parse(JSON.stringify(metric));
    assert.equal(hash(JSON.stringify([baseline.reading, saved.calls])), unchangedInputs, "Saved observations were modified");
    assert.deepEqual(reading.words.filter(word => baseline.reading.words.includes(word)), baseline.reading.words,
      "Ordering policy replaced or reordered untouched words");
    oldRows.push(saved.metric); rows.push(metric);
    const detail = { id: fixture.id, oldMissed: saved.metric.missedSites, newMissed: metric.missedSites,
      oldFalseGroups: saved.metric.falseSemanticDifferenceGroups, newFalseGroups: metric.falseSemanticDifferenceGroups,
      oldReview: saved.metric.currentUiReviewUnits, newReview: cards, orderReviews: applied.retryReviews.filter(row => row.readingOrder),
      finalDifferenceGroups: comparison.differences.map(({ expected, observed }) => ({ expected, observed })) };
    if (!isDeepStrictEqual(saved.reading.words, reading.words) || !isDeepStrictEqual(saved.reading.retryReviews, reading.retryReviews)) readingChanges.push(fixture.id);
    if (detail.oldMissed !== detail.newMissed || detail.oldFalseGroups !== detail.newFalseGroups || detail.oldReview !== detail.newReview ||
        saved.metric.ocr.characterEdits !== metric.ocr.characterEdits || saved.metric.ocr.wordEdits !== metric.ocr.wordEdits) changes.push(detail);
    if (previous) {
      const prior = previousById.get(fixture.id);
      assert.ok(prior, `Previous replay omitted ${fixture.id}`);
      if (!isDeepStrictEqual(prior, metric)) previousChanges.push({ id: fixture.id, previous: prior, current: metric });
    }
    await appendFile(join(output, "records.jsonl"), JSON.stringify({ caseId: fixture.id, baselineSha256: base.sha256,
      strictRecordSha256: strict.sha256, discoveryRowSha256: saved.discoveryRowSha256,
      originalImageSha256: fixture.imageSha256, originalPixelSha256: fixture.pixelSha256,
      metric, reading, comparison }) + "\n");
  }
  const after = await snapshot();
  assert.equal(after.sha256, before.sha256, "Source changed during replay");
  const sourceHashes = Object.fromEntries(before.files.filter(row => ["src/verifier/photoReadingOrder.js", "src/verifier/photoOcrRetry.js",
    "src/verifier/photoReading.js", "src/verifier/reviewFindings.js"].includes(row.path)).map(row => [row.path, row.sha256]));
  const report = { metadata, complete: true, recognitionCalls: 0, imageDecodes: 0, runtimeSourceStable: true,
    independentObservationsPreserved: true, scope: metadata.scope, sourceHashes, sourceAfter: after,
    manifestSha256: manifest.sha256, old: summarize(oldRows).overall, new: summarize(rows).overall,
    previous: previous ? { sha256: previous.sha256, summary: previous.value.new, identicalRecords: rows.length - previousChanges.length,
      changedRecords: previousChanges.length, changes: previousChanges } : null, changes, readingChanges, records: rows };
  await writeFile(join(output, "replay.json"), JSON.stringify(report, null, 2) + "\n");
  await writeFile(join(output, "summary.json"), JSON.stringify({ complete: true, cases: rows.length, sourceHashes,
    old: report.old, new: report.new, previousIdenticalRecords: report.previous?.identicalRecords ?? null,
    previousChangedRecords: report.previous?.changedRecords ?? null }, null, 2) + "\n");
  complete = true;
  console.log(JSON.stringify({ complete, cases: rows.length, changedOutcomesAgainstStrict: changes.length, changedReadingsAgainstStrict: readingChanges.length,
    previousChangedRecords: report.previous?.changedRecords ?? null, falseGroups: report.new.unchanged.falseSemanticDifferenceGroups,
    reviewCards: report.new.currentUiReviewUnits, detected: report.new.altered.detectedSites, sourceHashes }));
} finally {
  if (!complete) await writeFile(join(output, "incomplete.json"), JSON.stringify({ complete: false, completedCases: rows.length }) + "\n");
  await server.close();
}

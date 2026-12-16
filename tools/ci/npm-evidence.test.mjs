import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAuditReport } from "./npm-audit-report.mjs";
import { bundleEvidenceKinds, identifyWorkerBundle, identifyWranglerBundle, summarizeBundleInputs, validateBundleEvidence } from "../../frontend/scripts/bundleEvidence.mjs";
import { renderNotices, verifyNoticeOutput, verifyCoveredPackages, verifyCopiedComponentNotices, verifyCopiedComponentTree } from "../../frontend/scripts/distributionNotices.mjs";

function auditReport(vulnerabilities = {}, counts = {}) {
  return { auditReportVersion: 2, vulnerabilities, metadata: {
    vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0, ...counts }
  } };
}

test("npm audit accepts complete clean and consistent mixed-severity reports", () => {
  assert.equal(validateAuditReport(auditReport(), 0).total, 0);
  const mixed = auditReport({ a: { severity: "high" }, b: { severity: "moderate" } },
    { high: 1, moderate: 1, total: 2 });
  assert.equal(validateAuditReport(mixed, 1).high, 1);
  assert.equal(validateAuditReport(mixed, 0).high, 1);
});

test("npm audit fails closed when totals or per-severity counts contradict package records", () => {
  const records = { example: { severity: "high" } };
  for (const counts of [{}, { total: 1 }, { low: 1, total: 1 }, { high: 1, total: 2 }]) {
    assert.throws(() => validateAuditReport(auditReport(records, counts), 0), /inconsistent/);
  }
  assert.throws(() => validateAuditReport(auditReport({}, { critical: 1, total: 1 }), 1), /inconsistent/);
});

test("npm audit rejects unsupported or malformed evidence", () => {
  const unsupported = auditReport();
  unsupported.auditReportVersion = 1;
  for (const report of [null, unsupported, auditReport([]), auditReport({}, { high: -1 })]) {
    assert.throws(() => validateAuditReport(report, 0), /complete advisory report/);
  }
  assert.throws(() => validateAuditReport(auditReport(), 1), /complete advisory report/);
  assert.throws(() => validateAuditReport(auditReport({ example: { severity: "unexpected" } }), 0), /invalid advisory severity/);
});

const licenseScript = fileURLToPath(new URL("./npm-license-evidence.mjs", import.meta.url));
const metadata = { version: "1.0.0", license: "MIT" };

async function fixture(t, packages) {
  const root = await mkdtemp(join(tmpdir(), "qred-npm-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3,
    packages: { "": { name: "fixture" }, ...packages } }));
  return root;
}

async function install(root, path, name, manifest = {}) {
  const location = join(root, path);
  await mkdir(location, { recursive: true });
  await writeFile(join(location, "package.json"), JSON.stringify({ name, ...metadata, ...manifest }));
  return location;
}

async function collect(root) {
  const output = join(root, "evidence");
  const result = spawnSync(process.execPath, [licenseScript, root, output], { encoding: "utf8" });
  if (result.error) throw result.error;
  assert.ok([0, 1].includes(result.status), result.stderr);
  return { status: result.status, report: JSON.parse(await readFile(join(output, "report.json"), "utf8")), output };
}

test("license evidence distinguishes absent optional dependencies and preserves nested notices", async t => {
  const root = await fixture(t, {
    "node_modules/parent": metadata,
    "node_modules/parent/node_modules/child": metadata,
    "node_modules/optional": { ...metadata, optional: true },
    "node_modules/development": { ...metadata, dev: true }
  });
  await install(root, "node_modules/parent", "parent");
  const nested = await install(root, "node_modules/parent/node_modules/child", "child");
  const notice = Buffer.from("Synthetic license notice\n");
  await writeFile(join(nested, "LICENSE"), notice);
  const { status, report, output } = await collect(root);
  assert.equal(status, 0);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.optionalNotInstalled.map(p => p.path), ["node_modules/optional"]);
  assert.deepEqual(report.packages.map(p => p.name), ["parent", "child"]);
  assert.ok(report.packages[0].review.some(reason => /No root-level notice/.test(reason)));
  const entry = report.packages[1].noticeFiles[0];
  assert.equal(entry.bytes, notice.length);
  assert.equal(entry.sha256, createHash("sha256").update(notice).digest("hex"));
  assert.deepEqual(await readFile(join(output, entry.path)), notice);
});

// Only a missing package directory is an acceptable optional omission.
// An installed directory with a missing/broken manifest is incomplete evidence.
test("license evidence fails for installed optional packages with missing or malformed manifests", async t => {
  const root = await fixture(t, {
    "node_modules/valid": metadata,
    "node_modules/missing": { ...metadata, optional: true },
    "node_modules/malformed": { ...metadata, optional: true },
    "node_modules/wrong-version": metadata
  });
  await install(root, "node_modules/valid", "valid");
  await mkdir(join(root, "node_modules/missing"), { recursive: true });
  await mkdir(join(root, "node_modules/malformed"), { recursive: true });
  await writeFile(join(root, "node_modules/malformed/package.json"), "{");
  await install(root, "node_modules/wrong-version", "wrong-version", { version: "2.0.0" });
  const { status, report } = await collect(root);
  assert.equal(status, 1);
  assert.deepEqual(report.optionalNotInstalled, []);
  assert.deepEqual(report.errors.map(error => error.path),
    ["node_modules/malformed", "node_modules/missing", "node_modules/wrong-version"]);
  assert.match(report.errors[1].problem, /Incomplete installed package manifest/);
});

test("bundle evidence maps scoped and nested inputs to exact lockfile identities without raw paths", () => {
  const root = join(tmpdir(), "synthetic-qred-frontend");
  const lock = {
    "node_modules/@scope/parent": { version: "2.0.0" },
    "node_modules/@scope/parent/node_modules/child": { version: "1.0.0" },
    "node_modules/child": { version: "3.0.0" },
    "node_modules/unused": { version: "4.0.0" },
  };
  const parent = join(root, "node_modules/@scope/parent/index.js");
  const report = summarizeBundleInputs([
    parent, parent, "node_modules/@scope/parent/other.js?worker",
    "node_modules/@scope/parent/node_modules/child/index.js",
    "node_modules/child/index.js", "src/main.js",
    "\0virtual", "../private/synthetic.js", "node_modules/unknown/index.js",
  ], root, lock);
  assert.deepEqual(report.counts, { package: 4, project: 1, unclassified: 3 });
  assert.equal(report.inputCount, 8);
  assert.deepEqual(report.packages.map(p => [p.name, p.version, p.inputCount]), [
    ["@scope/parent", "2.0.0", 2], ["child", "1.0.0", 1], ["child", "3.0.0", 1],
  ]);
  assert.ok(!JSON.stringify(report).includes("synthetic"));
  assert.ok(!JSON.stringify(report).includes("index.js"));
  assert.ok(!JSON.stringify(report).includes("unused"));
});

test("bundle evidence rejects empty input and does not treat unlocked inputs as known", () => {
  const root = join(tmpdir(), "synthetic-qred-frontend");
  assert.throws(() => summarizeBundleInputs([], root, {}), /Empty bundle input/);
  const report = summarizeBundleInputs(["node_modules/unknown/index.js"], root, {});
  assert.deepEqual(report.packages, []);
  assert.deepEqual(report.counts, { package: 0, project: 0, unclassified: 1 });
});

test("bundle evidence validation reconciles exact lock bytes, revision, identities and input counts", () => {
  const packages = {
    "node_modules/@scope/parent": { version: "2.0.0" },
    "node_modules/@scope/parent/node_modules/child": { version: "1.0.0" },
    "node_modules/alias": { name: "actual", version: "3.0.0" },
  };
  const lockText = JSON.stringify({ packages });
  const revision = "a".repeat(40);
  const root = join(tmpdir(), "synthetic-qred-frontend");
  const report = { kind: "browser", ...summarizeBundleInputs([
    "node_modules/@scope/parent/index.js", "node_modules/@scope/parent/node_modules/child/index.js",
    "node_modules/alias/index.js", "src/main.js", "\0virtual",
  ], root, packages), schema: 2, revision, lockSha256: createHash("sha256").update(lockText).digest("hex") };
  assert.deepEqual(validateBundleEvidence(report, "browser", lockText, revision),
    { kind: "browser", inputCount: 5, packageLocations: 3 });
  assert.throws(() => validateBundleEvidence(report, "pages-worker", lockText, revision), /bundle evidence/);
  assert.throws(() => validateBundleEvidence(report, "browser", lockText + "\n", revision), /bundle evidence/);
  assert.throws(() => validateBundleEvidence(report, "browser", lockText, "b".repeat(40)), /bundle evidence/);
  for (const mutate of [
    r => { r.schema = 1; },
    r => { r.inputCount++; },
    r => { r.counts.project = -1; },
    r => { r.counts.unclassified = 1.5; },
    r => { r.counts.package--; r.counts.project++; },
    r => { r.packages[0].inputCount = 0; },
    r => { r.packages[0].version = "9.9.9"; },
    r => { r.packages[0].name = "wrong"; },
    r => { r.packages[0].location = "../private/module.js"; },
    r => { r.packages[0].location = "node_modules/unknown"; },
    r => { r.packages[1] = { ...r.packages[0] }; },
    r => { r.packages[0].moduleId = "/private/module.js"; },
    r => { r.rawIds = ["private"]; },
    r => { r.packages = []; },
  ]) {
    const bad = structuredClone(report);
    mutate(bad);
    assert.throws(() => validateBundleEvidence(bad, "browser", lockText, revision), /bundle/i);
  }
  const local = { ...report, revision: null };
  assert.doesNotThrow(() => validateBundleEvidence(local, "browser", lockText, null));
});

test("separate Vite workers have distinct required evidence and reject unknown entries", () => {
  const root = join(tmpdir(), "synthetic-qred-frontend");
  const createBundle = entry => ({
    entry: { type: "chunk", isEntry: true, facadeModuleId: join(root, entry),
      modules: { [join(root, entry)]: {} } },
    shared: { type: "chunk", isEntry: false, modules: { "node_modules/parent/index.js": {} } },
    asset: { type: "asset", source: "not a module" },
  });
  const packages = { "node_modules/parent": { version: "1.0.0" } };
  const lockText = JSON.stringify({ packages });
  const revision = "a".repeat(40);
  const reviewed = [{ location: "node_modules/parent", name: "parent", version: "1.0.0" }];
  for (const [entry, kind] of [
    ["src/qr/photoScan.worker.js", "photo-scan-worker"],
    ["src/verifier/inkDiscovery.worker.js", "ink-discovery-worker"],
  ]) {
    assert.ok(bundleEvidenceKinds.includes(kind));
    const evidence = identifyWorkerBundle(createBundle(entry), root);
    assert.equal(evidence.kind, kind);
    assert.deepEqual(evidence.ids, [join(root, entry), "node_modules/parent/index.js"]);
    const report = { ...summarizeBundleInputs(evidence.ids, root, packages), kind, schema: 2,
      revision, lockSha256: createHash("sha256").update(lockText).digest("hex") };
    assert.equal(validateBundleEvidence(report, kind, lockText, revision).packageLocations, 1);
    assert.doesNotThrow(() => verifyCoveredPackages([report], reviewed));
    assert.throws(() => verifyCoveredPackages([report], []), /needs notice review/);
    assert.throws(() => validateBundleEvidence(report, "browser", lockText, revision), /bundle evidence/);
  }
  assert.equal(new Set(bundleEvidenceKinds).size, 6);
  assert.throws(() => identifyWorkerBundle(createBundle("src/new.worker.js"), root), /Unreviewed/);
  assert.throws(() => identifyWorkerBundle({}, root), /one identifiable/);
  const ambiguous = createBundle("src/qr/photoScan.worker.js");
  ambiguous.second = { ...ambiguous.entry };
  assert.throws(() => identifyWorkerBundle(ambiguous, root), /one identifiable/);
});

test("Wrangler evidence requires actual output and the QRed Worker entry, and covers emitted package inputs", async t => {
  const root = await mkdtemp(join(tmpdir(), "qred-wrangler-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "out");
  await mkdir(out);
  const entry = "frontend/worker/index.js";
  const dependency = "frontend/node_modules/parent/index.js";
  const injected = "external-injected/middleware.js";
  const unused = "frontend/node_modules/unused/index.js";
  const meta = { inputs: { [entry]: {}, [dependency]: {}, [injected]: {}, [unused]: {} },
    outputs: { "out/index.js": { inputs: { [entry]: { bytesInOutput: 100 },
      [dependency]: { bytesInOutput: 20 }, [injected]: { bytesInOutput: 4 } } },
      "out/index.js.map": { inputs: {} } } };
  assert.throws(() => identifyWranglerBundle(meta, root, out), /ENOENT/);
  await writeFile(join(out, "index.js"), "synthetic worker");
  const ids = identifyWranglerBundle(meta, root, out);
  const packages = { "node_modules/parent": { version: "1.0.0" } };
  const lockText = JSON.stringify({ packages });
  const revision = "a".repeat(40);
  const kind = "wrangler-worker";
  const report = { ...summarizeBundleInputs(ids, join(root, "frontend"), packages), kind, schema: 2,
    revision, lockSha256: createHash("sha256").update(lockText).digest("hex") };
  assert.deepEqual(report.counts, { package: 1, project: 1, unclassified: 1 });
  assert.equal(validateBundleEvidence(report, kind, lockText, revision).packageLocations, 1);
  assert.throws(() => verifyCoveredPackages([report], []), /needs notice review/);
  assert.doesNotThrow(() => verifyCoveredPackages([report], [{ location: "node_modules/parent",
    name: "parent", version: "1.0.0" }]));
  assert.throws(() => validateBundleEvidence(report, "pages-worker", lockText, revision), /bundle evidence/);
  const absent = structuredClone(meta);
  delete absent.outputs["out/index.js"].inputs[entry];
  assert.throws(() => identifyWranglerBundle(absent, root, out), /does not contain/);
  const malformed = structuredClone(meta);
  malformed.outputs["out/index.js"].inputs[dependency].bytesInOutput = -1;
  assert.throws(() => identifyWranglerBundle(malformed, root, out), /Invalid Wrangler output input/);
  const outside = structuredClone(meta);
  outside.outputs["other.js"] = outside.outputs["out/index.js"];
  assert.throws(() => identifyWranglerBundle(outside, root, out), /unexpected Wrangler bundle/);
  assert.throws(() => identifyWranglerBundle({}, root, out), /Invalid Wrangler metafile/);
});

test("alternate frontend-root Wrangler evidence is independently required and resolves relative inputs", async t => {
  const root = await mkdtemp(join(tmpdir(), "qred-frontend-wrangler-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const frontend = join(root, "frontend");
  const out = join(root, "out");
  await mkdir(frontend);
  await mkdir(out);
  await writeFile(join(out, "index.js"), "synthetic frontend-root worker");
  const entry = "worker/index.js";
  const dep = "node_modules/parent/index.js";
  const meta = { inputs: { [entry]: {}, [dep]: {} },
    outputs: { "../out/index.js": { inputs: {
      [entry]: { bytesInOutput: 100 }, [dep]: { bytesInOutput: 20 } } } } };
  const expectedEntry = join(frontend, entry);
  const ids = identifyWranglerBundle(meta, frontend, out, expectedEntry);
  assert.deepEqual(ids, [expectedEntry, join(frontend, dep)]);
  assert.throws(() => identifyWranglerBundle(meta, frontend, out), /does not contain/);
  const lockText = JSON.stringify({ packages: { "node_modules/parent": { version: "1.0.0" } } });
  const revision = "a".repeat(40);
  const kind = "wrangler-frontend-worker";
  const report = { ...summarizeBundleInputs(ids, frontend, JSON.parse(lockText).packages), kind, schema: 2,
    revision, lockSha256: createHash("sha256").update(lockText).digest("hex") };
  assert.ok(bundleEvidenceKinds.includes(kind));
  assert.equal(validateBundleEvidence(report, kind, lockText, revision).packageLocations, 1);
  assert.throws(() => validateBundleEvidence(report, "wrangler-worker", lockText, revision), /bundle evidence/);
  assert.throws(() => verifyCoveredPackages([report], []), /needs notice review/);
});

test("production notice generation preserves exact upstream bytes and rejects missing or stale output", async t => {
  const root = await fixture(t, { "node_modules/parent": metadata });
  const directory = await install(root, "node_modules/parent", "parent");
  const notice = Buffer.from("Synthetic notice with CRLF\r\nCopyright fixture\r\n");
  await writeFile(join(directory, "LICENSE"), notice);
  const reviewed = [{ location: "node_modules/parent", name: "parent", version: "1.0.0",
    files: [{ file: "LICENSE", sha256: createHash("sha256").update(notice).digest("hex") }] }];
  const output = join(root, "build");
  await mkdir(output);
  const rendered = await renderNotices(root, reviewed);
  const reviewedSha256 = createHash("sha256").update(rendered).digest("hex");
  assert.ok(rendered.includes(notice));
  await assert.rejects(verifyNoticeOutput(root, output, reviewed, reviewedSha256), /ENOENT/);
  const destination = join(output, "THIRD-PARTY-NOTICES.txt");
  await writeFile(destination, rendered);
  await verifyNoticeOutput(root, output, reviewed, reviewedSha256);
  await assert.rejects(verifyNoticeOutput(root, output, reviewed, "0".repeat(64)), /changed consolidated notice hash/);
  await assert.rejects(verifyNoticeOutput(root, output, reviewed), /changed consolidated notice hash/);
  await writeFile(destination, rendered.subarray(0, rendered.length - 5));
  await assert.rejects(verifyNoticeOutput(root, output, reviewed, reviewedSha256), /Stale or incomplete/);
  await writeFile(join(directory, "NOTICE"), "New upstream notice");
  await assert.rejects(renderNotices(root, reviewed), /changed notice file list/);
  await rm(join(directory, "NOTICE"));
  await writeFile(join(directory, "LICENSE"), "Changed upstream notice");
  await assert.rejects(renderNotices(root, reviewed), /changed notice bytes/);
  await rm(join(directory, "LICENSE"));
  await assert.rejects(renderNotices(root, reviewed), /changed notice file list/);
  await writeFile(join(directory, "LICENSE"), notice);
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "parent", version: "2.0.0" }));
  await assert.rejects(renderNotices(root, reviewed), /changed package/);
});

test("every package observed in the covered build reports requires a matching reviewed notice", () => {
  const entry = { location: "node_modules/parent", name: "parent", version: "1.0.0" };
  assert.doesNotThrow(() => verifyCoveredPackages([{ packages: [entry] }], [entry]));
  assert.throws(() => verifyCoveredPackages([{ packages: [entry] }], []), /needs notice review/);
  assert.throws(() => verifyCoveredPackages([{ packages: [{ ...entry, version: "2.0.0" }] }], [entry]), /needs notice review/);
});

test("copied component notices require exact locked sources and complete production bytes", async t => {
  const root = await fixture(t, { "node_modules/parent": metadata });
  const directory = await install(root, "node_modules/parent", "parent");
  const notice = Buffer.from("Synthetic upstream component license\r\n");
  const generated = Buffer.from("Synthetic component attribution\n");
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const output = join(root, "build");
  await mkdir(join(output, "component"), { recursive: true });
  const source = join(directory, "LICENSE");
  const destination = join(output, "component", "LICENSE");
  const generatedPath = join(output, "component", "NOTICE");
  await writeFile(source, notice);
  const reviewed = { packages: [{ name: "parent", version: "1.0.0",
    files: [["LICENSE", "component/LICENSE", hash(notice)]] }],
    generated: [["component/NOTICE", hash(generated)]] };
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /ENOENT/);
  await writeFile(destination, notice);
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /ENOENT/);
  await writeFile(generatedPath, generated);
  await verifyCopiedComponentNotices(root, output, reviewed);
  await writeFile(destination, "truncated");
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /stale copied/);
  await writeFile(source, "truncated");
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed component source/);
  await writeFile(source, notice);
  await writeFile(destination, notice);
  await writeFile(generatedPath, "changed");
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed generated/);
  await writeFile(generatedPath, generated);
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "parent", version: "2.0.0" }));
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed copied component/);
});


test("English model upstream notices are retained and reject missing or changed output", async t => {
  const root = await fixture(t, {});
  const output = join(root, "build");
  const directory = join(output, "ocr/v1");
  await mkdir(directory, { recursive: true });
  const source = new URL("../../frontend/scripts/third-party/english-model/", import.meta.url);
  const names = ["LICENSE-tessdata-best.txt","LICENSE-naptha-tessdata.txt","NOTICE-english-model.txt"];
  const manifest = JSON.parse(await readFile(new URL("../../frontend/scripts/reviewedComponentNotices.json", import.meta.url), "utf8"));
  const generated = manifest.generated.filter(([path]) => names.includes(path.split("/").at(-1)));
  assert.equal(generated.length, names.length);
  const reviewed = { packages: [], generated };
  for (const name of names) await writeFile(join(directory, name), await readFile(new URL(name, source)));
  await verifyCopiedComponentNotices(root, output, reviewed);
  for (const name of names) {
    const path = join(directory, name);
    const bytes = await readFile(path);
    await rm(path);
    await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /ENOENT/);
    await writeFile(path, Buffer.concat([bytes, Buffer.from("changed")]));
    await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed generated/);
    await writeFile(path, bytes);
  }
  await verifyCopiedComponentNotices(root, output, reviewed);
});


test("copied component trees reject missing, modified and extra files even when notices remain", async t => {
  const root = await mkdtemp(join(tmpdir(), "qred-component-tree-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "v1");
  await mkdir(dir);
  const notice = Buffer.from("Synthetic license");
  const model = Buffer.from("Synthetic runtime");
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const expected = { files: 2, sha256: hash([
    "v1/LICENSE.txt\0" + notice.length + "\0" + hash(notice) + "\n",
    "v1/worker.js\0" + model.length + "\0" + hash(model) + "\n",
  ].join("")) };
  await writeFile(join(dir, "LICENSE.txt"), notice);
  const runtime = join(dir, "worker.js");
  await assert.rejects(verifyCopiedComponentTree(root, expected), /changed copied component tree/);
  await writeFile(runtime, model);
  await verifyCopiedComponentTree(root, expected);
  await writeFile(runtime, "Changed runtime");
  await assert.rejects(verifyCopiedComponentTree(root, expected), /changed copied component tree/);
  await writeFile(runtime, model);
  const extra = join(dir, "obsolete.js");
  await writeFile(extra, model);
  await assert.rejects(verifyCopiedComponentTree(root, expected), /changed copied component tree/);
  await rm(extra);
  await symlink(runtime, extra);
  await assert.rejects(verifyCopiedComponentTree(root, expected), /Unexpected copied component entry/);
  await rm(extra);
  await assert.rejects(verifyCopiedComponentTree(root, undefined), /Invalid reviewed component tree/);
  await verifyCopiedComponentTree(root, expected);
});


test("Tesseract worker sidecar is pinned and rejects coordinated source/output changes", async t => {
  const manifest = JSON.parse(await readFile(new URL("../../frontend/scripts/reviewedComponentNotices.json", import.meta.url), "utf8"));
  const entry = manifest.packages.find(component => component.name === "tesseract.js");
  const sourcePath = "dist/worker.min.js.LICENSE.txt";
  const destination = "ocr/v1/worker.min.js.LICENSE.txt";
  const pinned = entry.files.find(row => row[0] === sourcePath);
  assert.deepEqual(pinned, [sourcePath, destination, "45f54171aeaa1d10c0c1a66f374b7bba1f02472b1487fbe892eec04f840002ac"]);
  assert.equal(entry.version, "6.0.1");
  assert.equal(entry.integrity, "sha512-/sPvMvrCtgxnNRCjbTYbr7BRu0yfWDsMZQ2a/T5aN/L1t8wUQN6tTWv6p6FwzpoEBA0jrN2UD2SX4QQFRdoDbA==");
  assert.equal(manifest.trees.ocr.files, 14);
  const location = "node_modules/tesseract.js";
  const root = await fixture(t, { [location]: { version: entry.version, integrity: entry.integrity } });
  const directory = await install(root, location, entry.name, { version: entry.version });
  const output = join(root, "build");
  await mkdir(join(directory, "dist"));
  await mkdir(join(output, "ocr/v1"), { recursive: true });
  const source = join(directory, sourcePath);
  const sidecar = join(output, destination);
  const bytes = Buffer.alloc(466, 65);
  const wrong = Buffer.alloc(466, 66);
  const hash = b => createHash("sha256").update(b).digest("hex");
  const reviewed = { packages: [{ ...entry, files: [[sourcePath, destination, hash(bytes)]] }], generated: [] };
  await writeFile(source, bytes);
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /ENOENT/);
  await writeFile(sidecar, wrong);
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /stale copied/);
  await writeFile(sidecar, bytes);
  await verifyCopiedComponentNotices(root, output, reviewed);
  // Matching source and destination are not sufficient, even at the exact size.
  await writeFile(source, wrong);
  await writeFile(sidecar, wrong);
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed component source/);
  await assert.rejects(verifyCopiedComponentNotices(root, output, { packages: [{ ...entry, files: [pinned] }], generated: [] }), /changed component source/);
  await writeFile(source, bytes);
  await writeFile(sidecar, bytes);
  const runtime = join(output, "ocr/v1/worker.min.js");
  const original = Buffer.from("Original worker");
  await writeFile(runtime, original);
  const expected = { files: 2, sha256: hash(
    "v1/worker.min.js\0" + original.length + "\0" + hash(original) + "\n" +
    "v1/worker.min.js.LICENSE.txt\0" + bytes.length + "\0" + hash(bytes) + "\n") };
  await verifyCopiedComponentTree(join(output, "ocr"), expected);
  await writeFile(runtime, "Changed worker");
  await assert.rejects(verifyCopiedComponentTree(join(output, "ocr"), expected), /changed copied component tree/);
  await writeFile(runtime, original);
  await writeFile(sidecar, wrong);
  await assert.rejects(verifyCopiedComponentTree(join(output, "ocr"), expected), /changed copied component tree/);
  await writeFile(sidecar, bytes);
  await writeFile(source, "Truncated");
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed component source/);
  await writeFile(source, bytes);
  await writeFile(join(root, "package-lock.json"), JSON.stringify({ packages: { [location]: { version: entry.version, integrity: "changed" } } }));
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed copied component/);
});

test("full OCR worker notices are pinned and missing or stale output is rejected", async t => {
  const root = await fixture(t, {});
  const output = join(root, "build");
  await mkdir(output);
  const name = "OCR-WORKER-THIRD-PARTY-NOTICES.txt";
  const source = new URL("../../frontend/public/" + name, import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("../../frontend/scripts/reviewedComponentNotices.json", import.meta.url), "utf8"));
  const expected = manifest.generated.filter(([path]) => path === name);
  assert.deepEqual(expected, [[name, "0841506eb4c601ea828dc606856561b1e101d0361a0a878e3d535f7855bd7a25"]]);
  const bytes = await readFile(source);
  for (const section of ["buffer 6.0.3", "ieee754 1.2.1", "zlibjs 0.3.1", "base64-js 1.5.1", "bmp-js 0.1.0", "is-url 1.2.4", "wasm-feature-detect 1.8.0", "idb-keyval 6.2.1", "webpack 5.98.0"]) {
    assert.ok(bytes.includes(Buffer.from("========== " + section + " ==========")));
  }
  const reviewed = { packages: [], generated: expected };
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /ENOENT/);
  const path = join(output, name);
  await writeFile(path, bytes);
  await verifyCopiedComponentNotices(root, output, reviewed);
  const stale = Buffer.from(bytes);
  stale[0] ^= 1;
  await writeFile(path, stale);
  await assert.rejects(verifyCopiedComponentNotices(root, output, reviewed), /changed generated/);
});

test("OCR worker SBOM entries match the source map and reviewed upstream versions", async () => {
  const { verifyWorkerDependencies } = await import("./ocr-worker-provenance.mjs");
  const read = path => readFile(new URL("../../frontend/" + path, import.meta.url), "utf8");
  const manifest = JSON.parse(await read("scripts/reviewedComponentNotices.json"));
  const { workerDependencies } = manifest.packages.find(pkg => pkg.name === "tesseract.js");
  const notice = await read("public/OCR-WORKER-THIRD-PARTY-NOTICES.txt");
  const modules = Object.keys(workerDependencies).filter(name => name !== "webpack").map(name => ({
    package: name, exactInstalledMatches: name === "regenerator-runtime" ? [{ version: "0.13.11" }] : [],
  }));
  const verify = dependencies => verifyWorkerDependencies(modules, notice, dependencies);
  verify(workerDependencies);
  assert.throws(() => verify({ ...workerDependencies, "idb-keyval": "6.2.5" }), /Review worker version/);
  assert.throws(() => verify({ ...workerDependencies, "regenerator-runtime": "0.0.0" }), /Review worker version/);
  modules.push({ package: "another-package" });
  assert.throws(() => verify(workerDependencies), /Review OCR worker SBOM entries/);
});

test("OCR worker source map identifies package-relative modules without exporting source or unsafe paths", async () => {
  const { summarizeWorkerMap } = await import("./ocr-worker-provenance.mjs");
  const map = { version: 3, file: "worker.min.js",
    sources: ["webpack://Tesseract/./node_modules/base64-js/index.js",
      "webpack://Tesseract/./node_modules/@scope/example/lib/file.js",
      "webpack://Tesseract/./node_modules/tr46/../private.js",
      "/private/runner/source.js", "webpack://Tesseract/runtime"],
    sourcesContent: ["first", "second", "secret", "private", null] };
  const rows = summarizeWorkerMap(map);
  assert.deepEqual(rows.map(({ package: p, module }) => [p, module]), [
    ["base64-js", "index.js"], ["@scope/example", "lib/file.js"],
    [null, null], [null, null], [null, null]
  ]);
  assert.equal(rows[0].sourceSha256, createHash("sha256").update("first").digest("hex"));
  assert.equal(rows[4].sourceSha256, null);
  assert.deepEqual(rows[2].flaggedNameHints, ["tr46"]);
  assert.equal(rows[2].classification, "unclassified");
  const classified = summarizeWorkerMap({ version: 3, file: "worker.min.js",
    sources: ["webpack://tesseract.js/./src/worker-script/browser/index.js", "webpack://tesseract.js/webpack/bootstrap",
      "webpack://Tesseract/./src/../outside.js"], sourcesContent: ["a", null, "b"] });
  assert.deepEqual(classified.map(row => row.classification), ["tesseract-source-candidate", "webpack-runtime-candidate", "unclassified"]);
  const output = JSON.stringify(rows);
  for (const forbidden of ["secret", "private", "webpack://", "first", "second"])
    assert.ok(!output.includes(forbidden));
  for (const bad of [{ ...map, file: "other.js" }, { ...map, sourcesContent: [] },
    { ...map, sourcesContent: [1, null, null, null, null] }])
    assert.throws(() => summarizeWorkerMap(bad));
});

test("OCR worker provenance rejects altered production worker and reports only exact installed module matches", async t => {
  const { collectWorkerProvenance } = await import("./ocr-worker-provenance.mjs");
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const worker = "synthetic worker\\n//# sourceMappingURL=worker.min.js.map\\n".replaceAll("\\n", "\n");
  const root = await fixture(t, {
    "node_modules/tesseract.js": { version: "6.0.1", integrity: "synthetic-integrity" },
    "node_modules/base64-js": { version: "1.5.1" },
    "node_modules/parent/node_modules/base64-js": { version: "1.0.0" }
  });
  const installed = await install(root, "node_modules/tesseract.js", "tesseract.js", { version: "6.0.1" });
  const good = await install(root, "node_modules/base64-js", "base64-js", { version: "1.5.1" });
  const bad = await install(root, "node_modules/parent/node_modules/base64-js", "base64-js", { version: "1.0.0" });
  await writeFile(join(good, "index.js"), "exact");
  await writeFile(join(bad, "index.js"), "different");
  await mkdir(join(installed, "dist"));
  await writeFile(join(installed, "dist/worker.min.js"), worker);
  const mapPath = join(installed, "dist/worker.min.js.map");
  const mapBytes = JSON.stringify({
    version: 3, file: "worker.min.js", sources: ["webpack://worker/./node_modules/base64-js/index.js"],
    sourcesContent: ["exact"]
  });
  await writeFile(mapPath, mapBytes);
  await mkdir(join(root, "scripts"));
  await writeFile(join(root, "scripts/reviewedComponentNotices.json"), JSON.stringify({ packages: [{
    name: "tesseract.js", version: "6.0.1", integrity: "synthetic-integrity",
    workerSourceMapSha256: digest(mapBytes),
    files: [["dist/worker.min.js", "ocr/v1/worker.min.js", digest(worker)]]
  }] }));
  await mkdir(join(root, "build/ocr/v1"), { recursive: true });
  const output = join(root, "build/ocr/v1/worker.min.js");
  await writeFile(output, worker);
  const report = await collectWorkerProvenance(root);
  assert.equal(report.workerSha256, digest(worker));
  assert.deepEqual(report.modules[0].exactInstalledMatches,
    [{ location: "node_modules/base64-js", version: "1.5.1" }]);
  assert.equal(report.npmArchiveVerified, false);
  await writeFile(mapPath, mapBytes.replace("exact", "other"));
  await assert.rejects(collectWorkerProvenance(root), /Changed reviewed OCR worker source map/);
  await writeFile(mapPath, mapBytes);
  const fakeArchive = join(root, "fake.tgz");
  await writeFile(fakeArchive, "not the locked archive");
  await assert.rejects(collectWorkerProvenance(root, fakeArchive), /archive integrity mismatch/);
  await writeFile(output, worker + "x");
  await assert.rejects(collectWorkerProvenance(root), /Production worker differs/);
});

test("embedded notices require exact upstream bytes in the correct component section", async () => {
  const { requireNoticeBytes } = await import("./ocr-worker-provenance.mjs");
  const text = "========== a 1 ==========\nreference\n\nExact upstream text\n\n========== b 1 ==========\nOther text\n";
  requireNoticeBytes(text, "a 1", Buffer.from("Exact upstream text\n"));
  assert.throws(() => requireNoticeBytes(text, "a 1", Buffer.from("Other text")), /changed upstream notice/);
  assert.throws(() => requireNoticeBytes(text, "a 1", Buffer.from("exact upstream text")), /changed upstream notice/);
  assert.throws(() => requireNoticeBytes(text, "c 1", Buffer.from("Other text")), /Missing or duplicate/);
  assert.throws(() => requireNoticeBytes(text, "a 1", Buffer.alloc(0)), /Empty upstream/);
});

test("reviewed OCR source classification rejects a missing match or an excluded package", async () => {
  const { assertReviewedWorkerModules } = await import("./ocr-worker-provenance.mjs");
  const rows = [];
  for (const [name, version, count] of [["bmp-js", "0.1.0", 3], ["is-url", "1.2.4", 1], ["wasm-feature-detect", "1.8.0", 1]]) {
    for (let i = 0; i < count; i++) rows.push({ classification: "package", package: name, flaggedNameHints: [],
      exactInstalledMatches: [{ location: "node_modules/" + name, version }] });
  }
  rows.push({ classification: "package", package: "idb-keyval", module: "dist/index.js",
    sourceSha256: "541fcbcdaeb77fa87250844fd40e1ed0faf79be2e7f29be1aefb8b9ca19f7ce5", flaggedNameHints: [] });
  for (const [classification, count] of [["package", 5], ["tesseract-source-candidate", 13], ["webpack-runtime-candidate", 6]]) {
    for (let i = 0; i < count; i++) rows.push({ classification, flaggedNameHints: [] });
  }
  assertReviewedWorkerModules(rows);
  rows[0].exactInstalledMatches = [];
  assert.throws(() => assertReviewedWorkerModules(rows), /Missing exact locked source match/);
  rows[0].exactInstalledMatches = [{ location: "node_modules/bmp-js", version: "0.1.0" }];
  rows[5].sourceSha256 = "changed";
  assert.throws(() => assertReviewedWorkerModules(rows), /Changed idb-keyval source/);
  rows[5].sourceSha256 = "541fcbcdaeb77fa87250844fd40e1ed0faf79be2e7f29be1aefb8b9ca19f7ce5";
  rows[29].flaggedNameHints = ["tr46"];
  assert.throws(() => assertReviewedWorkerModules(rows), /Previously excluded/);
});

// Review evidence for the opaque, separately copied Tesseract browser worker.
// Never publish source maps or original source text in deployment assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export function summarizeWorkerMap(map) {
  assert.equal(map?.version, 3, "Expected a v3 source map");
  assert.equal(map.file, "worker.min.js", "Unexpected mapped worker");
  assert.ok(Array.isArray(map.sources) && map.sources.length > 0 &&
    Array.isArray(map.sourcesContent) &&
    map.sources.length === map.sourcesContent.length, "Incomplete source map");
  return map.sources.map((name, index) => {
    const source = map.sourcesContent[index];
    assert.ok(typeof name === "string" && name.length > 0, "Invalid source name");
    assert.ok(source === null || typeof source === "string", "Invalid source content");
    // Only admit portable package-relative identifiers. Other sources remain
    // explicit unclassified rows, without leaking absolute paths or text.
    const tail = name.split("/node_modules/").at(-1);
    const candidate = tail !== name ? tail : name.startsWith("node_modules/") ? name.slice(13) : "";
    const match = /^((?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+)\/(.+)$/.exec(candidate);
    const safe = match && match[1].split("/").concat(match[2].split("/")).every(
      part => /^[a-zA-Z0-9_.@+-]+$/.test(part) && part !== "." && part !== "..");
    // Safe classification hints, not proof of module ownership. Never emit
    // unclassified raw names; fixed categories also cover path-like variants.
    const own = /^webpack:\/\/(?:Tesseract|tesseract\.js)\/\.\/src\/[a-zA-Z0-9_.@+/-]+$/.test(name) &&
      !name.split("/").includes("..");
    const runtime = /^webpack:\/\/(?:Tesseract|tesseract\.js)\/webpack\/[a-zA-Z0-9_.+ /-]+$/.test(name) &&
      !name.split("/").includes("..");
    const flaggedNameHints = ["tr46", "node-fetch", "whatwg-url", "@napi-rs/canvas", "@tesseract.js-data/eng"]
      .filter(candidate => name.includes(candidate));
    return {
      classification: safe ? "package" : own ? "tesseract-source-candidate" : runtime ? "webpack-runtime-candidate" : "unclassified",
      flaggedNameHints,
      sourceNameSha256: hash(name),
      sourceSha256: source === null ? null : hash(source),
      package: safe ? match[1] : null,
      module: safe ? match[2] : null
    };
  });
}

// Check a separately retrieved npm archive against the reviewed SRI before
// reading members. Do not execute package code or extract paths to disk.
export async function verifyWorkerArchive(archive, integrity, worker, map) {
  const actual = "sha512-" + createHash("sha512").update(await readFile(archive)).digest("base64");
  assert.equal(actual, integrity, "Worker npm archive integrity mismatch");
  for (const [member, bytes] of [["worker.min.js", worker], ["worker.min.js.map", map]]) {
    const archived = execFileSync("tar", ["-xOf", archive, "package/dist/" + member], { maxBuffer: 16 * 1024 * 1024 });
    assert.deepEqual(archived, bytes, "Installed worker archive member differs: " + member);
  }
}

export async function collectWorkerProvenance(frontend, archive) {
  const lock = JSON.parse(await readFile(join(frontend, "package-lock.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(frontend, "scripts/reviewedComponentNotices.json"), "utf8"));
  const reviewed = manifest.packages.find(p => p.name === "tesseract.js");
  const installedPath = join(frontend, "node_modules/tesseract.js");
  const installed = JSON.parse(await readFile(join(installedPath, "package.json"), "utf8"));
  const locked = lock.packages["node_modules/tesseract.js"];
  assert.equal(installed.name, reviewed.name);
  assert.equal(installed.version, reviewed.version);
  assert.equal(locked.version, reviewed.version);
  assert.equal(locked.integrity, reviewed.integrity);
  const worker = await readFile(join(installedPath, "dist/worker.min.js"));
  const output = await readFile(join(frontend, "build/ocr/v1/worker.min.js"));
  assert.equal(hash(worker), reviewed.files.find(f => f[0] === "dist/worker.min.js")[2]);
  assert.deepEqual(output, worker, "Production worker differs from installed worker");
  assert.match(worker.toString("utf8"), /\/\/# sourceMappingURL=worker\.min\.js\.map\s*$/);
  const map = await readFile(join(installedPath, "dist/worker.min.js.map"));
  assert.equal(hash(map), reviewed.workerSourceMapSha256, "Changed reviewed OCR worker source map");
  if (archive) await verifyWorkerArchive(archive, reviewed.integrity, worker, map);
  const modules = summarizeWorkerMap(JSON.parse(map));
  for (const row of modules) {
    row.exactInstalledMatches = [];
    if (!row.package || !row.sourceSha256) continue;
    for (const [location, entry] of Object.entries(lock.packages)) {
      if (!(location === "node_modules/" + row.package ||
        location.endsWith("/node_modules/" + row.package))) continue;
      // Lockfile paths must be ordinary relative package paths.
      if (!location.split("/").every(p => /^[a-zA-Z0-9_.@+-]+$/.test(p) && p !== "." && p !== "..")) continue;
      try {
        const bytes = await readFile(join(frontend, location, row.module));
        if (hash(bytes) === row.sourceSha256) {
          const candidate = JSON.parse(await readFile(join(frontend, location, "package.json"), "utf8"));
          if (candidate.name === row.package && candidate.version === entry.version)
            row.exactInstalledMatches.push({ location, version: entry.version });
        }
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      }
    }
  }
  return { schema: 2, npmArchiveVerified: Boolean(archive), workerVersion: reviewed.version, workerSha256: hash(worker),
    lockSha256: hash(await readFile(join(frontend, "package-lock.json"))),
    sourceMapSha256: hash(map), modules };
}


// Only exact root notice names are read; archive members never extract to disk.
const noticeName = /^(?:licen[cs]e|notice|copying)(?:[.-][a-zA-Z0-9_.-]+)?$/i;
const observed = [["bmp-js", "0.1.0", 3], ["is-url", "1.2.4", 1], ["wasm-feature-detect", "1.8.0", 1]];
const idbHash = "541fcbcdaeb77fa87250844fd40e1ed0faf79be2e7f29be1aefb8b9ca19f7ce5";

export function assertReviewedWorkerModules(modules) {
  assert.equal(modules.length, 30, "Changed reviewed worker module count");
  for (const [category, count] of [["package", 11], ["tesseract-source-candidate", 13], ["webpack-runtime-candidate", 6]]) {
    assert.equal(modules.filter(row => row.classification === category).length, count, "Changed worker source category: " + category);
  }
  assert.ok(modules.every(row => row.flaggedNameHints.length === 0), "Previously excluded worker dependency name observed");
  for (const [name, version, count] of observed) {
    const rows = modules.filter(row => row.package === name);
    assert.equal(rows.length, count, "Changed observed worker modules: " + name);
    assert.ok(rows.every(row => row.exactInstalledMatches.some(match => match.location === "node_modules/" + name && match.version === version)),
      "Missing exact locked source match: " + name);
  }
  const idb = modules.filter(row => row.package === "idb-keyval");
  assert.equal(idb.length, 1);
  assert.equal(idb[0].module, "dist/index.js");
  assert.equal(idb[0].sourceSha256, idbHash, "Changed idb-keyval source");
}

export function requireNoticeBytes(notice, label, bytes) {
  assert.ok(bytes.length > 0, "Empty upstream notice: " + label);
  const marker = "========== " + label + " ==========\n";
  const start = notice.indexOf(marker);
  assert.ok(start >= 0 && notice.indexOf(marker, start + marker.length) === -1, "Missing or duplicate notice section: " + label);
  const end = notice.indexOf("\n========== ", start + marker.length);
  const section = Buffer.from(notice.slice(start + marker.length, end === -1 ? undefined : end));
  assert.ok(section.includes(bytes), "Missing or changed upstream notice bytes: " + label);
}

async function verifyArchiveSRI(archive, integrity) {
  const actual = "sha512-" + createHash("sha512").update(await readFile(archive)).digest("base64");
  assert.equal(actual, integrity, "Reviewed dependency archive integrity mismatch");
}

function archiveMember(archive, member) {
  return execFileSync("tar", ["-xOf", archive, member], { maxBuffer: 16 * 1024 * 1024 });
}

async function verifyArchivedNotices(archive, integrity, label, notice, source) {
  await verifyArchiveSRI(archive, integrity);
  if (source) assert.equal(hash(archiveMember(archive, source[0])), source[1], "Published dependency source does not match pinned worker map");
  const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .split("\n").filter(name => name.startsWith("package/") && noticeName.test(name.slice(8)));
  assert.ok(files.length > 0, "No upstream root notice in archive: " + label);
  for (const file of files) requireNoticeBytes(notice, label, archiveMember(archive, file));
  return files.length;
}

export function verifyWorkerDependencies(modules, notice, workerDependencies) {
  const names = new Set(modules.map(row => row.package).filter(Boolean));
  names.add("webpack");
  assert.deepEqual(new Set(Object.keys(workerDependencies)), names, "Review OCR worker SBOM entries");
  for (const [name, version] of Object.entries(workerDependencies)) {
    if (name === "regenerator-runtime") {
      assert(modules.some(row => row.package === name && row.exactInstalledMatches.some(m => m.version === version)),
        "Review worker version: " + name);
    } else {
      assert(notice.includes("========== " + name + " " + version + " =========="), "Review worker version: " + name);
    }
  }
}

export async function verifyObservedWorkerNotices(frontend, report, archiveDir) {
  assert.equal(report.npmArchiveVerified, true);
  assertReviewedWorkerModules(report.modules);
  const notice = await readFile(join(frontend, "build/OCR-WORKER-THIRD-PARTY-NOTICES.txt"), "utf8");
  const checked = [];
  for (const [name, version] of observed) {
    const root = join(frontend, "node_modules", name);
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    assert.equal(pkg.name, name);
    assert.equal(pkg.version, version);
    const files = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isFile() && noticeName.test(entry.name));
    assert.ok(files.length > 0, "No locked installed root notice: " + name);
    for (const file of files) requireNoticeBytes(notice, name + " " + version, await readFile(join(root, file.name)));
    checked.push({ name, version, rootNoticeFiles: files.length });
  }
  // Tesseract 6.0.1's upstream release lock, not QRed's newer installed idb-keyval.
  // The exact idb source hash must match; Webpack runtime version is corroborated
  // by the release lock, not a claim of reproducible minifier output.
  const idb = await verifyArchivedNotices(join(archiveDir, "idb-keyval-6.2.1.tgz"),
    "sha512-8Sb3veuYCyrZL+VBt9LJfZjLUPWVvqn8tG28VqYNFCo43KHcKuq+b4EiXGeuaLAQWL2YmyDgMp2aSpH9JHsEQg==",
    "idb-keyval 6.2.1", notice, ["package/dist/index.js", idbHash]);
  const webpack = await verifyArchivedNotices(join(archiveDir, "webpack-5.98.0.tgz"),
    "sha512-UFynvx+gM44Gv9qFgj0acCQK2VE1CtdfwFdimkapco3hlPCJ/zeq73n2yVKimVbtm+TnApIugGhLJnkU6gjYXA==",
    "webpack 5.98.0", notice);
  checked.push({ name: "idb-keyval", version: "6.2.1", rootNoticeFiles: idb, sourceMatched: true },
    { name: "webpack", version: "5.98.0", rootNoticeFiles: webpack, versionBasis: "upstream release lock" });
  const manifest = JSON.parse(await readFile(join(frontend, "scripts/reviewedComponentNotices.json"), "utf8"));
  const { workerDependencies } = manifest.packages.find(p => p.name === "tesseract.js");
  verifyWorkerDependencies(report.modules, notice, workerDependencies);
  return checked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 6, "Usage: node ocr-worker-provenance.mjs FRONTEND OUTPUT EXACT_NPM_ARCHIVE EMBEDDED_ARCHIVE_DIR");
  const report = await collectWorkerProvenance(resolve(process.argv[2]), resolve(process.argv[4]));
  report.reviewedEmbeddedNotices = await verifyObservedWorkerNotices(resolve(process.argv[2]), report, resolve(process.argv[5]));
  await mkdir(dirname(process.argv[3]), { recursive: true });
  await writeFile(process.argv[3], JSON.stringify(report, null, 2) + "\n");
}

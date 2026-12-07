// Review evidence for the opaque, separately copied Tesseract browser worker.
// Never publish source maps or original source text in deployment assets.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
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
    return {
      sourceNameSha256: hash(name),
      sourceSha256: source === null ? null : hash(source),
      package: safe ? match[1] : null,
      module: safe ? match[2] : null
    };
  });
}

export async function collectWorkerProvenance(frontend) {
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
  return { schema: 1, workerVersion: reviewed.version, workerSha256: hash(worker),
    lockSha256: hash(await readFile(join(frontend, "package-lock.json"))),
    sourceMapSha256: hash(map), modules };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 4, "Usage: node ocr-worker-provenance.mjs FRONTEND OUTPUT");
  const report = await collectWorkerProvenance(resolve(process.argv[2]));
  await mkdir(dirname(process.argv[3]), { recursive: true });
  await writeFile(process.argv[3], JSON.stringify(report, null, 2) + "\n");
}

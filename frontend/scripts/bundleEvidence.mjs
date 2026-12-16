import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const frontend = fileURLToPath(new URL("../", import.meta.url));
const evidenceDir = fileURLToPath(new URL("../../test-artifacts/bundle-evidence/", import.meta.url));
export const evidenceEnabled = process.env.QRED_BUNDLE_EVIDENCE === "1";

// Only emit lockfile-relative package identities, never raw module IDs,
// absolute checkout paths, source text, environment values or sourcemaps.
export function summarizeBundleInputs(ids, root, lockPackages) {
  const unique = new Set(ids);
  if (!unique.size) throw Error("Empty bundle input evidence");
  const packages = new Map();
  const counts = { package: 0, project: 0, unclassified: 0 };
  for (const id of unique) {
    if (typeof id !== "string" || !id || id.startsWith("\0")) {
      counts.unclassified++;
      continue;
    }
    const path = relative(root, resolve(root, id.split("?")[0])).split(sep).join("/");
    if (path === ".." || path.startsWith("../") || isAbsolute(path)) {
      counts.unclassified++;
      continue;
    }
    const parts = path.split("/");
    const index = parts.lastIndexOf("node_modules");
    if (index < 0) {
      counts.project++;
      continue;
    }
    const end = index + (parts[index + 1]?.startsWith("@") ? 3 : 2);
    const location = parts.slice(0, end).join("/");
    const record = Object.hasOwn(lockPackages, location) ? lockPackages[location] : null;
    if (!record || typeof record.version !== "string" || end >= parts.length) {
      counts.unclassified++;
      continue;
    }
    const entry = packages.get(location) ?? {
      location, name: record.name ?? parts.slice(index + 1, end).join("/"),
      version: record.version, inputCount: 0,
    };
    entry.inputCount++;
    packages.set(location, entry);
    counts.package++;
  }
  return {
    schema: 1, inputCount: unique.size, counts,
    packages: [...packages.values()].sort((a, b) => a.location < b.location ? -1 : a.location > b.location ? 1 : 0),
  };
}

const sha256 = text => createHash("sha256").update(text).digest("hex");
// Each Vite worker is built in a separate plugin pipeline. Require an
// individually identified report rather than allowing one worker to overwrite
// another or treating a worker-free browser report as complete coverage.
const workerEntries = new Map([
  ["src/qr/photoScan.worker.js", "photo-scan-worker"],
  ["src/verifier/inkDiscovery.worker.js", "ink-discovery-worker"],
]);
export const verifierBundleKinds = Object.freeze(["browser", ...workerEntries.values()]);
export const bundleEvidenceKinds = Object.freeze([...verifierBundleKinds, "pages-worker", "wrangler-worker", "wrangler-frontend-worker"]);
const revision = () => /^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? "")
  ? process.env.GITHUB_SHA : null;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const exactKeys = (value, keys) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
// npm lockfile locations, including scoped and nested installations. Reject
// absolute paths, traversal and raw module IDs even if present in a report.
const packageLocation = /^(?:node_modules\/(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+\/)*node_modules\/(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/;

export function validateBundleEvidence(report, kind, lockText, expectedRevision) {
  const lockPackages = JSON.parse(lockText).packages;
  if (!bundleEvidenceKinds.includes(kind) || !exactKeys(report, ["kind", "schema", "revision", "lockSha256", "inputCount", "counts", "packages"]) ||
      report.schema !== 2 || report.kind !== kind || report.revision !== expectedRevision ||
      (expectedRevision !== null && !/^[0-9a-f]{40}$/.test(expectedRevision)) ||
      report.lockSha256 !== sha256(lockText) || !nonnegative(report.inputCount) || report.inputCount === 0 ||
      !exactKeys(report.counts, ["package", "project", "unclassified"]) ||
      !Object.values(report.counts).every(nonnegative) || !Array.isArray(report.packages) ||
      Object.values(report.counts).reduce((a, b) => a + b, 0) !== report.inputCount) {
    throw Error("Invalid bundle evidence metadata or counts");
  }
  let packageCount = 0;
  const seen = new Set();
  for (const entry of report.packages) {
    if (!exactKeys(entry, ["location", "name", "version", "inputCount"]) ||
        typeof entry.location !== "string" || !packageLocation.test(entry.location) ||
        entry.location.split("/").some(part => part === "." || part === "..") ||
        seen.has(entry.location) || !Object.hasOwn(lockPackages, entry.location) ||
        !nonnegative(entry.inputCount) || entry.inputCount === 0) {
      throw Error("Invalid or duplicate bundle package location/count");
    }
    const record = lockPackages[entry.location];
    const name = record.name ?? entry.location.split("node_modules/").at(-1);
    if (typeof record.version !== "string" || typeof entry.version !== "string" ||
        entry.version !== record.version || entry.name !== name) {
      throw Error("Bundle package identity does not match lockfile");
    }
    seen.add(entry.location);
    packageCount += entry.inputCount;
  }
  if (!Number.isSafeInteger(packageCount) || packageCount !== report.counts.package) {
    throw Error("Inconsistent bundle package counts");
  }
  return { kind, inputCount: report.inputCount, packageLocations: seen.size };
}

export function writeBundleEvidence(kind, ids) {
  if (!evidenceEnabled) return;
  if (!bundleEvidenceKinds.includes(kind)) throw Error("Unknown bundle evidence kind");
  const lockText = readFileSync(resolve(frontend, "package-lock.json"), "utf8");
  const report = { kind, ...summarizeBundleInputs(ids, frontend, JSON.parse(lockText).packages),
    schema: 2, revision: revision(), lockSha256: sha256(lockText) };
  validateBundleEvidence(report, kind, lockText, revision());
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(resolve(evidenceDir, kind + ".json"), JSON.stringify(report, null, 2) + "\n");
}

// Wrangler uses the configuration's project root as esbuild's absWorkingDir.
// Use output inputs, not the full dependency graph, and never retain raw metadata.
export function identifyWranglerBundle(meta, root, outputDir, entryPath = resolve(root, "frontend/worker/index.js")) {
  if (!meta || typeof meta !== "object" || !meta.inputs || !meta.outputs
      || typeof meta.inputs !== "object" || typeof meta.outputs !== "object"
      || Array.isArray(meta.inputs) || Array.isArray(meta.outputs)) {
    throw Error("Invalid Wrangler metafile");
  }
  const ids = new Set();
  let workerEntry = false;
  let outputs = 0;
  for (const [filename, output] of Object.entries(meta.outputs)) {
    if (!/\.(?:m?js|cjs)$/.test(filename)) continue;
    const path = resolve(root, filename);
    const local = relative(outputDir, path);
    if (!local || local === ".." || local.startsWith(".." + sep) || isAbsolute(local)
        || !lstatSync(path).isFile() || lstatSync(path).size === 0) {
      throw Error("Missing or unexpected Wrangler bundle output");
    }
    if (!output || !output.inputs || typeof output.inputs !== "object"
        || Array.isArray(output.inputs) || !Object.keys(output.inputs).length) {
      throw Error("Missing Wrangler output inputs");
    }
    outputs++;
    for (const [id, contribution] of Object.entries(output.inputs)) {
      if (!id || !Object.hasOwn(meta.inputs, id) || !nonnegative(contribution?.bytesInOutput)) {
        throw Error("Invalid Wrangler output input");
      }
      const resolved = resolve(root, id);
      ids.add(resolved);
      if (resolved === entryPath && contribution.bytesInOutput > 0) {
        workerEntry = true;
      }
    }
  }
  if (!outputs || !workerEntry) throw Error("Wrangler bundle does not contain the QRed Worker entry");
  return [...ids];
}

export function identifyWorkerBundle(bundle, root) {
  const chunks = Object.values(bundle).filter(output => output.type === "chunk");
  const entries = chunks.filter(output => output.isEntry);
  if (entries.length !== 1 || typeof entries[0].facadeModuleId !== "string") {
    throw Error("Expected one identifiable Vite worker entry");
  }
  const path = relative(root, resolve(root, entries[0].facadeModuleId.split("?")[0])).split(sep).join("/");
  const kind = workerEntries.get(path);
  if (!kind) throw Error("Unreviewed Vite worker entry");
  return { kind, ids: chunks.flatMap(output => Object.keys(output.modules)) };
}

// A new instance is required for each parallel Vite worker build.
export function workerBundleEvidence() {
  return {
    name: "qred-worker-bundle-evidence",
    apply: "build",
    generateBundle(_options, bundle) {
      const { kind, ids } = identifyWorkerBundle(bundle, frontend);
      writeBundleEvidence(kind, ids);
    },
  };
}

export function browserBundleEvidence() {
  return {
    name: "qred-bundle-evidence",
    apply: "build",
    generateBundle(_options, bundle) {
      const ids = Object.values(bundle).filter(output => output.type === "chunk")
        .flatMap(output => Object.keys(output.modules));
      writeBundleEvidence("browser", ids);
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.env.GITHUB_ACTIONS === "true" && revision() === null) {
    throw Error("Missing valid CI revision for bundle evidence");
  }
  if (process.argv.length === 5 && ["--collect-wrangler", "--collect-wrangler-frontend"].includes(process.argv[2])) {
    if (!evidenceEnabled) throw Error("Enable QRED_BUNDLE_EVIDENCE for Wrangler collection");
    const meta = JSON.parse(readFileSync(resolve(process.argv[3]), "utf8"));
    const frontendRoot = process.argv[2] === "--collect-wrangler-frontend";
    const root = frontendRoot ? frontend : resolve(frontend, "..");
    const ids = identifyWranglerBundle(meta, root, resolve(process.argv[4]), resolve(frontend, "worker/index.js"));
    writeBundleEvidence(frontendRoot ? "wrangler-frontend-worker" : "wrangler-worker", ids);
  } else if (process.argv.length === 3 && process.argv[2] === "--validate") {
    const lockText = readFileSync(resolve(frontend, "package-lock.json"), "utf8");
    for (const kind of bundleEvidenceKinds) {
      const report = JSON.parse(readFileSync(resolve(evidenceDir, kind + ".json"), "utf8"));
      console.log(JSON.stringify(validateBundleEvidence(report, kind, lockText, revision())));
    }
  } else {
    throw Error("Usage: node frontend/scripts/bundleEvidence.mjs --validate | --collect-wrangler METAFILE OUTDIR | --collect-wrangler-frontend METAFILE OUTDIR");
  }
}

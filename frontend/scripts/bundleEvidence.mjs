import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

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

export function writeBundleEvidence(kind, ids) {
  if (!evidenceEnabled) return;
  if (kind !== "browser" && kind !== "pages-worker") throw Error("Unknown bundle evidence kind");
  const lock = JSON.parse(readFileSync(resolve(frontend, "package-lock.json"), "utf8"));
  const report = summarizeBundleInputs(ids, frontend, lock.packages);
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(resolve(evidenceDir, kind + ".json"), JSON.stringify({ kind, ...report }, null, 2) + "\n");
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

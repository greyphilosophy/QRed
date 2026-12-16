import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { JsonValidator } from "@cyclonedx/cyclonedx-library/Validation";
import { resources } from "../src/restricted/assets.js";
import pins from "../src/restricted/pins.json" with { type: "json" };
import { validateBundleEvidence, verifierBundleKinds } from "./bundleEvidence.mjs";
import copied from "./reviewedComponentNotices.json" with { type: "json" };

const frontend = resolve(import.meta.dirname, "..");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const id = ({ name, version }) => name + "@" + version;
const validator = new JsonValidator("1.5");

export function npmInventory() {
  return JSON.parse(execFileSync("npm", [
    "sbom", "--sbom-format=cyclonedx", "--package-lock-only", "--include=dev", "--offline", "--ignore-scripts",
  ], { cwd: frontend, maxBuffer: 8 * 1024 * 1024 }));
}

function goFiles(assets) {
  const entries = new Map();
  for (const resource of [...resources(false), ...resources(true)]) {
    const path = resource.path.slice(1);
    assert.equal(assets.get(path), resource.sha256, "Missing or changed " + path);
    const properties = [{ name: "qred:go-toolchain", value: pins.toolchain }];
    if (resource.kind === "wasm") properties.push({ name: "qred:go-fips140", value: pins.version });
    entries.set(path, {
      "bom-ref": path, type: "file", name: path, properties,
      hashes: [{ alg: "SHA-256", content: resource.sha256 }],
    });
  }
  return entries;
}

function releaseComponents({ commit, files, reports, npm, lock }) {
  assert.equal(npm.bomFormat, "CycloneDX");
  assert.equal(npm.specVersion, "1.5");
  const { packages } = JSON.parse(lock);
  const assets = new Map(files.map(file => [file.path, file.sha256]));
  const inventory = new Map(npm.components.map(c => [id(c), c]));
  const components = new Map();
  function include(pkg, source, location) {
    const ref = id(pkg);
    const entry = inventory.get(ref);
    if (location) {
      const locked = packages[location];
      assert.equal(locked?.version, pkg.version, "Lockfile version mismatch for " + ref);
      assert.equal(entry?.["bom-ref"], ref, "Missing npm component " + ref);
      const hash = entry.hashes?.find(h => h.alg === "SHA-512");
      assert(hash && entry.purl, "Missing npm package identity or hash for " + ref);
      assert.equal("sha512-" + Buffer.from(hash.content, "hex").toString("base64"), locked.integrity,
        "Lockfile integrity mismatch for " + ref);
    }
    if (!components.has(ref)) {
      const { name, version } = pkg;
      const component = {
        "bom-ref": ref, type: "library", name, version, properties: [],
        purl: entry?.purl ?? "pkg:npm/" + ref,
        hashes: entry?.hashes, licenses: entry?.licenses,
      };
      const patch = join(frontend, "patches", name.replace("/", "+") + "+" + version + ".patch");
      if (location && existsSync(patch)) {
        component.properties.push({ name: "qred:patch-sha256", value: sha256(readFileSync(patch)) });
      }
      components.set(ref, component);
    }
    components.get(ref).properties.push({ name: "qred:source", value: source });
    return ref;
  }

  for (const kind of verifierBundleKinds) {
    const report = reports[kind];
    validateBundleEvidence(report, kind, lock, commit);
    if (kind === "browser") assert(report.packages.length, "Missing browser package evidence");
    for (const pkg of report.packages) include(pkg, kind, pkg.location);
  }
  const embedded = new Map();
  for (const pkg of copied.packages) {
    for (const [, path, hash] of pkg.files) assert.equal(assets.get(path), hash, "Missing or changed " + path);
    const ref = include(pkg, "copied", "node_modules/" + pkg.name);
    if (pkg.workerDependencies) {
      embedded.set(ref, Object.entries(pkg.workerDependencies).map(([name, version]) =>
        include({ name, version }, "ocr-worker-upstream-lock")));
    }
  }

  return { components, embedded, go: goFiles(assets) };
}

function dependencyGraph(root, npm, { components, embedded, go }) {
  const graph = new Map(npm.dependencies.map(d => [d.ref, d.dependsOn]));
  const direct = graph.get(npm.metadata.component["bom-ref"]).filter(ref => components.has(ref));
  const dependencies = [...components.keys()].map(ref => {
    const edges = (graph.get(ref) ?? []).filter(child => components.has(child));
    return { ref, dependsOn: [...new Set([...edges, ...(embedded.get(ref) ?? [])])].sort() };
  });
  direct.push(...go.keys());
  dependencies.unshift({ ref: root, dependsOn: direct.sort() });
  const children = new Map(dependencies.map(d => [d.ref, d.dependsOn]));
  const reachable = new Set([root]);
  for (const ref of reachable) for (const child of children.get(ref) ?? []) reachable.add(child);
  assert.deepEqual(reachable, new Set([root, ...components.keys(), ...go.keys()]), "Disconnected SBOM components");
  return dependencies;
}

export async function releaseSbom({ commit, archiveSha256, files, reports, npm }) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(archiveSha256, /^[a-f0-9]{64}$/);
  const lock = readFileSync(join(frontend, "package-lock.json"), "utf8");
  const root = "qred-offline@" + commit;
  const inventory = releaseComponents({ commit, files, reports, npm, lock });
  const bom = {
    bomFormat: "CycloneDX", specVersion: "1.5", version: 1, serialNumber: npm.serialNumber,
    metadata: {
      timestamp: npm.metadata.timestamp, lifecycles: [{ phase: "post-build" }],
      tools: [...npm.metadata.tools, { name: "QRed release SBOM generator", version: commit }],
      component: {
        "bom-ref": root, type: "application", name: "QRed offline verifier", version: commit,
        hashes: [{ alg: "SHA-256", content: archiveSha256 }],
        properties: [{ name: "qred:frontend-lock-sha256", value: sha256(lock) }],
      },
    },
    components: [...inventory.components.values(), ...inventory.go.values()],
    dependencies: dependencyGraph(root, npm, inventory),
    compositions: [{ aggregate: "incomplete", assemblies: [root] }],
  };
  const json = JSON.stringify(bom, null, 2) + "\n";
  assert.deepEqual(await validator.validate(json), null, "Invalid CycloneDX SBOM");
  return json;
}

export async function writeReleaseSbom(destination, commit, files) {
  const reports = Object.fromEntries(verifierBundleKinds.map(kind => [
    kind, JSON.parse(readFileSync(join(frontend, "../test-artifacts/bundle-evidence", kind + ".json"), "utf8")),
  ]));
  const archiveSha256 = sha256(readFileSync(join(destination, "qred-offline.tar.gz")));
  const json = await releaseSbom({ commit, archiveSha256, files, reports, npm: npmInventory() });
  writeFileSync(join(destination, "qred-sbom.cdx.json"), json);
}

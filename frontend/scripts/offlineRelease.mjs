import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryBuild } from "../../tools/ci/build-asset-inventory.mjs";
import { writeReleaseSbom } from "./releaseSbom.mjs";
import { registryConfig } from "../src/registry/config.js";
import { authenticateRegistry } from "../src/registry/protocol.js";
import { LIST_PATH } from "../src/registry/transport.js";
import { publicRegistryPaths, registryIndex } from "./publicRegistries.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const indexPath = "registry/qred-registry.json";
const read = (dir, path) => readFileSync(join(dir, path), "utf8");

export function verifyIndex(build, commit, sourceRoot) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.equal(JSON.parse(read(build, "build-info.json")).commit, commit);
  const index = read(build, indexPath);
  const expected = registryIndex(commit, sourceRoot);
  assert.equal(index, JSON.stringify(expected, null, 2) + "\n", "Unexpected registry index");
  assert.deepEqual(registryIndex(commit, build), expected, "Registry differs from reviewed sources");
  return index;
}

export async function packageOfflineRelease(build, destination, commit, config = registryConfig) {
  const index = verifyIndex(build, commit);
  const { files } = await inventoryBuild(build);
  const pages = files.map(file => file.path).filter(path => !["_worker.js", "_routes.json", "_redirects", "_headers"].includes(path));
  for (const path of ["index.html", "app/index.html", "verify.htm", "sw.js", "THIRD-PARTY-NOTICES.txt", "security.html"]) {
    assert(pages.includes(path), "Missing release file " + path);
  }
  const registry = [indexPath, ...publicRegistryPaths, "security.html", "legal.css"];
  const allowed = new Set([...registry, "registry/account-issuers.json"]);
  if (config !== null) {
    const issuerList = LIST_PATH.slice(1);
    assert(pages.includes(issuerList), "Missing configured issuer list");
    await authenticateRegistry(read(build, issuerList), config);
    allowed.add(issuerList);
  }
  assert(pages.every(path => !path.startsWith("registry/") || allowed.has(path)), "Unexpected registry file");
  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, "qred-registry.json"), index);
  function archive(name, paths) {
    // Use explicit, sorted regular files, with no user or build-machine timestamps.
    assert(paths.every(path => /^[a-zA-Z0-9_][a-zA-Z0-9_./+-]*$/.test(path)), "Unexpected release path");
    execFileSync("tar", [
      "--create", "--gzip", "--file", resolve(destination, name),
      "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "--mode=0644",
      "--directory", root, "LICENSE", "--directory", resolve(build), ...paths.sort(),
    ], { env: { ...process.env, LC_ALL: "C" } });
  }
  archive("qred-registries.tar.gz", registry);
  archive("qred-offline.tar.gz", pages);
  return files;
}

if (import.meta.main) {
  const build = join(root, "frontend/build");
  const destination = join(root, "test-artifacts/offline-release");
  const files = await packageOfflineRelease(build, destination, process.env.GITHUB_SHA);
  await writeReleaseSbom(destination, process.env.GITHUB_SHA, files);
}

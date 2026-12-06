// Inventory only the completed deployment output; never publish the report itself.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

async function digest(path) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

export async function inventoryBuild(root) {
  if (!(await lstat(root)).isDirectory()) throw Error("Build root must be a real directory");
  const files = [];
  async function walk(directory, prefix = "") {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name);
      const key = prefix + name;
      const stat = await lstat(path);
      if (stat.isDirectory()) await walk(path, key + "/");
      else if (stat.isFile()) files.push({ path: key, ...await digest(path) });
      else throw Error("Unexpected non-regular build entry: " + key);
    }
  }
  await walk(root);
  if (!files.length) throw Error("Build output is empty");
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const groups = new Map();
  for (const { path, bytes } of files) {
    const group = path.includes("/") ? path.split("/")[0] : "(root)";
    const entry = groups.get(group) ?? { group, files: 0, bytes: 0 };
    entry.files++;
    entry.bytes += bytes;
    groups.set(group, entry);
  }
  return { schema: 1, fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    groups: [...groups.values()], files };
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

// Check an existing ancestor before recursive mkdir can follow a directory alias.
async function existingAncestor(path) {
  for (;;) {
    try {
      await lstat(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = dirname(path);
      if (parent === path) throw error;
      path = parent;
      continue;
    }
    return realpath(path);
  }
}

export async function writeInventory(root, output) {
  const canonicalRoot = await realpath(root);
  const destination = resolve(output);
  if (inside(canonicalRoot, destination) || inside(resolve(root), destination)) {
    throw Error("Inventory must be outside the deployment directory");
  }
  if (inside(canonicalRoot, await existingAncestor(dirname(destination)))) {
    throw Error("Inventory must be outside the deployment directory");
  }
  const report = await inventoryBuild(root);
  await mkdir(dirname(destination), { recursive: true });
  if (inside(canonicalRoot, await realpath(dirname(destination)))) {
    throw Error("Inventory must be outside the deployment directory");
  }
  // Exclusive creation also prevents following or overwriting a destination symlink.
  await writeFile(destination, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return report;
}


/** Check report accounting before treating it as a size baseline. */
function checkedFiles(report) {
  if (report?.schema !== 1 || !Array.isArray(report.files) || !report.files.length ||
      !Array.isArray(report.groups) || report.fileCount !== report.files.length) {
    throw Error("Invalid asset inventory schema or file count");
  }
  const files = new Map();
  const groups = new Map();
  let total = 0;
  for (const file of report.files) {
    if (typeof file?.path !== "string" ||
        file.path.split("/").some(part => !part || part === "." || part === "..") ||
        !Number.isSafeInteger(file.bytes) || file.bytes < 0 ||
        typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256) ||
        files.has(file.path)) throw Error("Invalid or duplicate asset inventory entry");
    files.set(file.path, file);
    total += file.bytes;
    const name = file.path.includes("/") ? file.path.split("/")[0] : "(root)";
    const group = groups.get(name) ?? { files: 0, bytes: 0 };
    group.files++;
    group.bytes += file.bytes;
    groups.set(name, group);
  }
  if (!Number.isSafeInteger(total) || total !== report.totalBytes ||
      report.groups.length !== groups.size) throw Error("Inconsistent asset inventory totals");
  for (const group of report.groups) {
    const expected = groups.get(group?.group);
    if (!expected || group.files !== expected.files || group.bytes !== expected.bytes) {
      throw Error("Inconsistent asset inventory group totals");
    }
    groups.delete(group.group);
  }
  return files;
}

// Compare only report metadata; this is a review aid, not proof of asset contents.
export function compareInventories(before, after) {
  const oldFiles = checkedFiles(before);
  const newFiles = checkedFiles(after);
  const oldGroups = new Map(before.groups.map(group => [group.group, group]));
  const newGroups = new Map(after.groups.map(group => [group.group, group]));
  const names = [...new Set([...oldGroups.keys(), ...newGroups.keys()])].sort();
  const groups = names.map(group => {
    const old = oldGroups.get(group)?.bytes ?? 0;
    const current = newGroups.get(group)?.bytes ?? 0;
    return { group, beforeBytes: old, afterBytes: current, deltaBytes: current - old };
  });
  const paths = [...new Set([...oldFiles.keys(), ...newFiles.keys()])].sort();
  const added = [], removed = [], changed = [];
  for (const path of paths) {
    const old = oldFiles.get(path);
    const current = newFiles.get(path);
    if (!old) added.push({ path, bytes: current.bytes });
    else if (!current) removed.push({ path, bytes: old.bytes });
    else if (old.sha256 !== current.sha256 || old.bytes !== current.bytes) {
      changed.push({ path, beforeBytes: old.bytes, afterBytes: current.bytes,
        deltaBytes: current.bytes - old.bytes });
    }
  }
  return { beforeBytes: before.totalBytes, afterBytes: after.totalBytes,
    deltaBytes: after.totalBytes - before.totalBytes,
    deltaFiles: after.fileCount - before.fileCount, groups, added, removed, changed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--compare") {
    if (args.length !== 3) throw Error("Usage: node tools/ci/build-asset-inventory.mjs --compare BEFORE.json AFTER.json");
    const [before, after] = await Promise.all(args.slice(1).map(async path => JSON.parse(await readFile(path, "utf8"))));
    console.log(JSON.stringify(compareInventories(before, after), null, 2));
  } else {
    const [root, output, ...extra] = args;
    if (!root || !output || extra.length) throw Error("Usage: node tools/ci/build-asset-inventory.mjs BUILD_DIR REPORT.json");
    const { fileCount, totalBytes, groups } = await writeInventory(root, output);
    console.log(JSON.stringify({ fileCount, totalBytes, groups }));
  }
}

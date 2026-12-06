// Inventory only the completed deployment output; never publish the report itself.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, output, ...extra] = process.argv.slice(2);
  if (!root || !output || extra.length) throw Error("Usage: node tools/ci/build-asset-inventory.mjs BUILD_DIR REPORT.json");
  const { fileCount, totalBytes, groups } = await writeInventory(root, output);
  console.log(JSON.stringify({ fileCount, totalBytes, groups }));
}

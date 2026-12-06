import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryBuild, writeInventory } from "./build-asset-inventory.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "qred-assets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "build");
  await mkdir(root);
  return { dir, root };
}

test("inventory includes copied binary assets and root worker, with stable order and sizes", async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, "ocr"));
  const binary = Buffer.from([0, 255, 2]);
  await writeFile(join(root, "ocr", "eng.traineddata.gz"), binary);
  await writeFile(join(root, "_worker.js"), "abc");
  await writeFile(join(root, "empty.txt"), "");
  const result = await inventoryBuild(root);
  assert.equal(result.fileCount, 3);
  assert.equal(result.totalBytes, 6);
  assert.deepEqual(result.files.map(f => f.path), ["_worker.js", "empty.txt", "ocr/eng.traineddata.gz"]);
  assert.equal(result.files[2].sha256, createHash("sha256").update(binary).digest("hex"));
  assert.deepEqual(result.groups, [{ group: "(root)", files: 2, bytes: 3 }, { group: "ocr", files: 1, bytes: 3 }]);
  assert.deepEqual(await inventoryBuild(root), result);
});

test("reject missing and empty output rather than reporting a successful empty build", async t => {
  const { dir, root } = await fixture(t);
  await assert.rejects(inventoryBuild(root), /empty/);
  await assert.rejects(inventoryBuild(join(dir, "missing")), { code: "ENOENT" });
});

test("reject a symlink instead of following paths outside the build", async t => {
  const { root, dir } = await fixture(t);
  await writeFile(join(dir, "outside"), "fictional");
  await symlink(join(dir, "outside"), join(root, "link"));
  await assert.rejects(inventoryBuild(root), /non-regular/);
});

test("report is outside deployment output and cannot overwrite an existing file", async t => {
  const { root, dir } = await fixture(t);
  await writeFile(join(root, "index.html"), "test");
  await assert.rejects(writeInventory(root, join(root, "manifest.json")), /outside/);
  const output = join(dir, "evidence", "report.json");
  const report = await writeInventory(root, output);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), report);
  await assert.rejects(writeInventory(root, output), { code: "EEXIST" });
  await symlink(root, join(dir, "alias"), "dir");
  await assert.rejects(writeInventory(root, join(dir, "alias", "report.json")), /outside/);
  assert.equal((await inventoryBuild(root)).fileCount, 1);
});

test("reject nested report paths through an alias before creating directories in the build", async t => {
  const { root, dir } = await fixture(t);
  await writeFile(join(root, "index.html"), "test");
  await symlink(root, join(dir, "alias"), "dir");
  await assert.rejects(writeInventory(root, join(dir, "alias", "new", "nested", "report.json")), /outside/);
  assert.deepEqual(await readdir(root), ["index.html"]);
});

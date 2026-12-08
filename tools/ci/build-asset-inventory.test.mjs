import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareInventories, inventoryBuild, writeInventory } from "./build-asset-inventory.mjs";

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

// Inventory only the completed deployment output; never publish the report itself.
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

// Exclusive creation also prevents following or overwriting a destination symlink.
test("reject a symlink at the report destination without modifying its target", async t => {
  const { root, dir } = await fixture(t);
  await writeFile(join(root, "index.html"), "test");
  const target = join(dir, "keep.json");
  const output = join(dir, "alias.json");
  await writeFile(target, "unchanged");
  await symlink(target, output);
  await assert.rejects(writeInventory(root, output), { code: "EEXIST" });
  assert.equal(await readFile(target, "utf8"), "unchanged");
  assert.deepEqual(await readdir(root), ["index.html"]);
});

// Check an existing ancestor before recursive mkdir can follow a directory alias.
test("reject nested report paths through an alias before creating directories in the build", async t => {
  const { root, dir } = await fixture(t);
  await writeFile(join(root, "index.html"), "test");
  await symlink(root, join(dir, "alias"), "dir");
  await assert.rejects(writeInventory(root, join(dir, "alias", "new", "nested", "report.json")), /outside/);
  assert.deepEqual(await readdir(root), ["index.html"]);
});

test("compare real inventories by group and path, including equal-size content changes", async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, "ocr"));
  await writeFile(join(root, "ocr", "model"), "123");
  await writeFile(join(root, "same-size"), "a");
  await writeFile(join(root, "removed"), "old");
  await writeFile(join(root, "unchanged"), "keep");
  const before = await inventoryBuild(root);
  await writeFile(join(root, "ocr", "model"), "12345");
  await writeFile(join(root, "same-size"), "b");
  await rm(join(root, "removed"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "assets", "new"), "new!");
  const after = await inventoryBuild(root);
  assert.deepEqual(compareInventories(before, after), {
    beforeBytes: 11, afterBytes: 14, deltaBytes: 3, deltaFiles: 0,
    groups: [
      { group: "(root)", beforeBytes: 8, afterBytes: 5, deltaBytes: -3 },
      { group: "assets", beforeBytes: 0, afterBytes: 4, deltaBytes: 4 },
      { group: "ocr", beforeBytes: 3, afterBytes: 5, deltaBytes: 2 }
    ],
    added: [{ path: "assets/new", bytes: 4 }],
    removed: [{ path: "removed", bytes: 3 }],
    changed: [
      { path: "ocr/model", beforeBytes: 3, afterBytes: 5, deltaBytes: 2 },
      { path: "same-size", beforeBytes: 1, afterBytes: 1, deltaBytes: 0 }
    ]
  });
  const unchanged = compareInventories(after, after);
  assert.equal(unchanged.deltaBytes, 0);
  assert.deepEqual([unchanged.added, unchanged.removed, unchanged.changed], [[], [], []]);
});

test("compare rejects inconsistent or malformed baseline metadata", async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, "file"), "test");
  const good = await inventoryBuild(root);
  for (const mutate of [
    r => { r.schema = 2; },
    r => { r.fileCount = 0; },
    r => { r.totalBytes++; },
    r => { r.groups[0].bytes++; },
    r => { r.files[0].sha256 = "not a digest"; },
    r => { r.files[0].path = "../outside"; },
    r => { r.files.push(r.files[0]); r.fileCount++; },
    r => { r.files[0].bytes = -1; },
    r => { r.groups.push(r.groups[0]); }
  ]) {
    const bad = structuredClone(good);
    mutate(bad);
    assert.throws(() => compareInventories(bad, good), /inventory/);
    assert.throws(() => compareInventories(good, bad), /inventory/);
  }
});

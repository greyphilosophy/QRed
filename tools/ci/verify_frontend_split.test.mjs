import test from "node:test";
import assert from "node:assert/strict";
import { inventory, plan, fastFiles, heavyFiles } from "../selection.mjs";

function verifyBoundary(data, selection) {
  const known = new Set(data.suites.vitest.map(path => path.slice("frontend/".length)));
  const owners = new Map();
  function own(path, group) {
    assert.ok(known.has(path), "Unknown test file: " + path);
    if (!owners.has(path)) owners.set(path, []);
    owners.get(path).push(group);
  }
  for (const path of fastFiles(data, selection)) own(path, "fast");
  for (const [group, args] of Object.entries(selection.heavy)) {
    const files = heavyFiles(args);
    assert.ok(files.length, "Empty heavy shard: " + group);
    for (const path of files) own(path, group);
  }
  for (const path of selection.watermark) own(path, "watermark");
  own(selection.ocr.file, "ocr");
  assert.equal(owners.size, known.size, "Missing Vitest files");
  const split = ["watermark-layout", "watermark-render", "watermark-footer"].sort();
  for (const [path, groups] of owners) {
    if (path === "src/pdfWatermark.test.js") assert.deepEqual([...groups].sort(), split);
    else assert.equal(groups.length, 1, "Duplicate test assignment: " + path);
  }
  assert.deepEqual(owners.get("src/pdf/navigationRestoration.test.js"), ["pdf-and-scanning"], "Navigation recovery must run exactly once in the heavy PDF shard");
  const patterns = split.map(name => {
    const args = selection.heavy[name];
    assert.equal(args[1], "-t");
    return new RegExp(args[2]);
  });
  const labels = ["analyzes logos", "defaults to watermarks", "Automatic uses a readable footer"];
  for (let mask = 0; mask < (1 << labels.length); mask++) {
    const title = "future watermark regression " + labels.filter((_, i) => mask & (1 << i)).join(" ");
    assert.equal(patterns.filter(pattern => pattern.test(title)).length, 1, "Unowned or duplicated watermark title: " + title);
  }
}

test("shared fast/heavy plan retains all current required partitions", () => verifyBoundary(inventory, plan));

test("rejects duplicate, unknown or incorrectly reassigned heavy tests", () => {
  let bad = structuredClone(plan);
  bad.heavy["pdf-and-scanning"].push("src/pdf/navigationRestoration.test.js");
  assert.throws(() => verifyBoundary(inventory, bad), /Duplicate test assignment/);
  bad = structuredClone(plan);
  bad.heavy["pdf-and-scanning"].push("src/unknown.test.js");
  assert.throws(() => verifyBoundary(inventory, bad), /Unknown test file/);
  bad = structuredClone(plan);
  bad.heavy["pdf-and-scanning"] = bad.heavy["pdf-and-scanning"].filter(path => !path.includes("navigationRestoration"));
  assert.throws(() => verifyBoundary(inventory, bad), /Navigation recovery/);
});

test("watermark title overlap is rejected even for future compound names", () => {
  const bad = structuredClone(plan);
  bad.heavy["watermark-footer"][2] = "Automatic uses a readable footer";
  assert.throws(() => verifyBoundary(inventory, bad), /Unowned or duplicated watermark title/);
});

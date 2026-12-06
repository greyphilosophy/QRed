import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const json = path => JSON.parse(read(path));
const catalog = json("docs/inventory.json");
const trace = json("docs/requirements-traceability.json");
const inventory = json("tests/inventory.json");

function exists(path) {
  try { statSync(join(root, path)); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}
function checkoutFiles() {
  return [...new Set(execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean))].filter(exists);
}
function localLinks(text) {
  return [...text.replace(/^ {0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, "")
    .matchAll(/!?\[[^\]\n]*\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)]
    .map(match => match[1].split("#")[0].split("?")[0])
    .filter(path => path && !/^[a-z][a-z\d+.-]*:/i.test(path) && !path.startsWith("//") && !path.startsWith("/"));
}
function resolveLink(doc, target) {
  const path = posix.normalize(posix.join(posix.dirname(doc), decodeURIComponent(target)));
  assert.ok(path !== ".." && !path.startsWith("../"), "Link leaves repository: " + doc + " → " + target);
  return path;
}
function validateCatalog(catalog, files) {
  assert.equal(catalog.schema, 1);
  const paths = catalog.documents.map(doc => doc.path);
  assert.deepEqual(paths, [...new Set(paths)].sort(), "Duplicate or unsorted documentation paths");
  assert.deepEqual(paths, files.filter(path => path.endsWith(".md")).sort(), "Uncataloged or stale Markdown path");
  const categories = ["index", "product", "architecture", "protocol", "security", "development", "decisions", "experiments", "archive", "support"];
  for (const doc of catalog.documents) {
    assert.ok(categories.includes(doc.category), "Unknown category: " + doc.path);
    const expected = ({ archive: "historical", experiments: "experimental", support: "support" })[doc.category] ?? "current";
    assert.equal(doc.status, expected, "Incorrect status: " + doc.path);
    assert.ok(typeof doc.purpose === "string" && doc.purpose.trim(), "Missing purpose: " + doc.path);
  }
}
function validateTrace(trace, requirements, catalog, inventory) {
  assert.equal(trace.schema, 1);
  const ids = [...requirements.matchAll(/^### (BR-\d{2}) — /gm)].map(match => match[1]);
  assert.ok(ids.length > 0);
  assert.deepEqual(ids, [...new Set(ids)].sort(), "Duplicate or unsorted requirement IDs");
  assert.deepEqual(trace.requirements.map(item => item.id), ids, "Requirement IDs and traceability differ");
  const current = new Set(catalog.documents.filter(doc => doc.status === "current").map(doc => doc.path));
  const suites = new Set(Object.values(inventory.suites).flat());
  for (const item of trace.requirements) {
    assert.ok(current.has(item.contract), "Missing current contract: " + item.id);
    assert.ok(item.tests.length > 0 && new Set(item.tests).size === item.tests.length, "Missing or duplicate test refs: " + item.id);
    for (const path of item.tests) assert.ok(suites.has(path), "Uninventoried test: " + path);
  }
  for (const item of trace.manual) {
    assert.ok(current.has(item.path) && item.requirements.length > 0 && item.requirements.every(id => ids.includes(id)) && item.limitation.trim(), "Invalid manual evidence: " + item.path);
  }
}
test("every Markdown file has one documented purpose and status", () => {
  validateCatalog(catalog, checkoutFiles());
});
test("current documentation local link paths exist", () => {
  const missing = [];
  for (const doc of catalog.documents.filter(doc => doc.status === "current")) {
    for (const target of localLinks(read(doc.path))) {
      if (!exists(resolveLink(doc.path, target))) missing.push(doc.path + " → " + target);
    }
  }
  assert.deepEqual(missing, [], "Broken local documentation paths");
});
test("stable product requirements reference current contracts and inventoried tests", () => {
  validateTrace(trace, read("BUSINESS_REQUIREMENTS.md"), catalog, inventory);
});
test("documented Make targets exist", () => {
  const make = read("Makefile");
  for (const target of catalog.makeTargets) assert.ok(make.split("\n").some(line => line.startsWith(target + ":")), "Missing Make target: " + target);
});
test("guards reject missing documents, invented test references and escaping links", () => {
  assert.throws(() => validateCatalog(catalog, [...checkoutFiles(), "docs/nonexistent.md"]), /Uncataloged/);
  const bad = structuredClone(trace);
  bad.requirements[0].tests.push("tests/nonexistent.py");
  assert.throws(() => validateTrace(bad, read("BUSINESS_REQUIREMENTS.md"), catalog, inventory), /Uninventoried/);
  assert.throws(() => resolveLink("README.md", "../outside"), /leaves repository/);
  assert.deepEqual(localLinks("[relative](a.md#heading) [external](https://example.com) [anchor](#heading)"), ["a.md"]);
});

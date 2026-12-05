import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));

function frontendTests(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) return frontendTests(full);
    if (!entry.isFile() || !/\.test\.(?:js|jsx)$/.test(entry.name)) return [];
    return [relative(join(root, "frontend"), full).replaceAll("\\", "/")];
  });
}

function verifyBoundary(command, workflow, allTestPaths) {
  const match = command.match(/--exclude '\*\*\/\{([^}]+)\}\.test\.js'/);
  assert.ok(match, "Fast Vitest exclusion group missing or changed");
  const excluded = match[1].split(",");
  assert.equal(new Set(excluded).size, excluded.length, "Duplicate fast exclusion");
  assert.ok(excluded.includes("navigationRestoration"), "Navigation recovery must be excluded from fast shards");
  const heavy = workflow.split("  frontend-heavy-tests:\n")[1]?.split("\n  e2e-tests:\n")[0];
  assert.ok(heavy, "Heavy frontend CI job missing");
  const pdfMatch = heavy.match(/- shard: pdf-and-scanning\s*\n\s*test_args: "([^"\n]+)"/);
  assert.ok(pdfMatch, "PDF-and-scanning heavy shard missing");
  const moved = "src/pdf/navigationRestoration.test.js";
  assert.equal(pdfMatch[1].split(/\s+/).filter(file => file === moved).length, 1,
    "Navigation recovery must run exactly once in the existing heavy PDF shard");
  for (const label of excluded) {
    const matching = allTestPaths.filter(file => basename(file) === label + ".test.js");
    assert.ok(matching.length, "Exclusion has no matching test file: " + label);
    for (const file of matching) {
      assert.ok(workflow.includes(file), "Excluded test has no CI owner: " + file);
    }
  }
}

test("the real fast/heavy split covers all excluded test files", () => {
  const pkg = JSON.parse(readFileSync(join(root, "frontend", "package.json"), "utf8"));
  const workflow = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
  const paths = [...frontendTests(join(root, "frontend", "src")), ...frontendTests(join(root, "frontend", "worker"))];
  verifyBoundary(pkg.scripts["test:fast"], workflow, paths);
});

test("detects an accidentally dropped, duplicated, or unowned test", () => {
  const command = "vitest run --exclude '**/{navigationRestoration}.test.js'";
  const workflow = "  frontend-heavy-tests:\n" +
    "          - shard: pdf-and-scanning\n" +
    "            test_args: \"src/pdf/navigationRestoration.test.js\"\n" +
    "\n  e2e-tests:\n";
  const files = ["src/pdf/navigationRestoration.test.js"];
  verifyBoundary(command, workflow, files);
  assert.throws(() => verifyBoundary(command, workflow.replace("navigationRestoration.test.js", "other.test.js"), files),
    /exactly once/);
  assert.throws(() => verifyBoundary("vitest run --exclude '**/{navigationRestoration,navigationRestoration}.test.js'",
    workflow, files), /Duplicate fast exclusion/);
  assert.throws(() => verifyBoundary("vitest run --exclude '**/{navigationRestoration,unowned}.test.js'",
    workflow, files), /no matching test file/);
});

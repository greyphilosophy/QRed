import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plan } from "../test-selection.mjs";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const source = readFileSync(new URL("../../frontend/src/verifier/sealingOcr.acceptance.test.js", import.meta.url), "utf8");

function selectedGroups(yaml) {
  const body = yaml.split("  sealing-ocr-acceptance:\n")[1]?.split("\n  sealing-ocr-acceptance-gate:\n")[0];
  assert.ok(body, "OCR acceptance matrix and aggregate job must both exist");
  const values = Object.entries(plan.ocr.groups);
  assert.deepEqual(values.map(item => item[0]), ["identifier", "illustrated-and-edits", "clear-and-other"]);
  assert.deepEqual(plan.ocr.workerArgs, ["--minWorkers=1", "--maxWorkers=1"]);
  assert.ok(body.includes("node ../tools/test-selection.mjs ci ocr"));
  const gate = yaml.split("  sealing-ocr-acceptance-gate:\n")[1]?.split(/\n  [\w-]+:\n/)[0] || "";
  assert.match(gate, /name: Fresh sealing through final OCR review/);
  assert.match(gate, /needs: sealing-ocr-acceptance/);
  assert.match(gate, /if: always\(\)/);
  assert.match(gate, /test "\$OCR_MATRIX_RESULT" = success/);
  return values.map(item => ({ group: item[0], matcher: new RegExp(item[1]) }));
}

function owner(groups, title) {
  const matches = groups.filter(group => group.matcher.test(title));
  assert.equal(matches.length, 1, "The OCR test title must have exactly one shard: " + title);
  return matches[0].group;
}

test("18 real OCR cases are distributed exactly once across independent fixture groups", () => {
  const groups = selectedGroups(workflow);
  const titles = [
    ["verifies a repeated wrong email reading using authenticated source pixels, without correcting its transcript", "identifier"],
    ["independently recovers a weak email from its original pixels when the reference has no OCR baseline", "identifier"],
    ...["digit", "domain", "localPart", "alias", "removal", "addition"].map(kind => [
      "locates the actual " + kind + " edit to a freshly sealed weak identifier",
      ["alias", "removal", "addition"].includes(kind) ? "illustrated-and-edits" : "identifier",
    ]),
    ...["clear", "illustrated"].flatMap(name => [
      ["fresh sealing to final review: " + name + " fictional fixture uses real source OCR and optically recovers the newly signed record",
        name === "clear" ? "clear-and-other" : "illustrated-and-edits"],
      ["fresh sealing to final review: " + name + " fictional fixture requires no review when the delivered document is unchanged",
        name === "clear" ? "clear-and-other" : "illustrated-and-edits"],
    ]),
    ...[["year", "illustrated"], ["banner", "illustrated"], ["removedLine", "clear"], ["addition", "clear"]]
      .map(([kind, name]) => ["locates a " + kind + " alteration after authenticating the original " + name + " seal",
        name === "illustrated" ? "illustrated-and-edits" : "clear-and-other"]),
    ["requires no review for the production navigation panel placed in verified clear source space", "clear-and-other"],
    ["finds the authenticated year hidden by a copied QRed navigation panel", "clear-and-other"],
  ];
  assert.equal(titles.length, 18);
  const totals = Object.fromEntries(groups.map(group => [group.group, 0]));
  for (const [title, expected] of titles) {
    assert.equal(owner(groups, title), expected, title);
    totals[expected]++;
  }
  assert.deepEqual(totals, { identifier: 5, "illustrated-and-edits": 7, "clear-and-other": 6 });
  assert.match(source, /describe\.each\(\["clear", "illustrated"\]\)/);
});

test("future test titles, including overlapping group labels, are exhaustively partitioned", () => {
  const groups = selectedGroups(workflow);
  const words = ["a future regression", "wrong email reading", "weak email", "weak identifier", "illustrated", "navigation panel",
    "locates the actual alias edit to a freshly sealed weak identifier"];
  for (let mask = 0; mask < (1 << words.length); mask++) {
    owner(groups, words.filter((_, index) => mask & (1 << index)).join(" ") || "new acceptance regression");
  }
});

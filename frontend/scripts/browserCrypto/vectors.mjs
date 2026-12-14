import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const revision = "c719d09ba78c58c8a2083f0967c23fafb2e088bc";
const base = `https://raw.githubusercontent.com/usnistgov/ACVP-Server/${revision}/gen-val/json-files`;
const digests = {
  keyGen: {
    prompt: "e452891e6849605ece0dedaf0d4cd216cda283abd950d7503921e7b46a3f7953",
    expectedResults: "2de20e48f07d0e3895b84197917f564504670f17c368a36eae1eed4bc20dbf85",
  },
  sigGen: {
    prompt: "ac916a58f4db15d30684686deaec4426b8d713932f0389ff2728e93abd7f62d6",
    expectedResults: "17bf0355c6e30c58bf2947d01c1018c0290cb675faf1801a480ab2887e435261",
  },
  sigVer: {
    prompt: "c079f98addbde09bb8a577fa37683fa592a32e82ea116f1de21c91eda8c8c9bb",
    expectedResults: "09404115e6ae01df4d7da39d26923f5e7d0f4f4aa8337968e06151ec322e4013",
  },
};

function load(directory, mode, name) {
  const path = join(directory, `${mode}-${name}.json`);
  const present = existsSync(path);
  const bytes = present ? readFileSync(path) : execFileSync("curl", [
    "--fail", "--silent", "--show-error", "--retry", "3", "--max-time", "90", "--proto", "=https",
    `${base}/ML-DSA-${mode}-FIPS204/${name}.json`,
  ], { maxBuffer: 6 * 1024 * 1024 });
  assert.equal(createHash("sha256").update(bytes).digest("hex"), digests[mode][name], `ACVP integrity: ${mode} ${name}`);
  if (!present) writeFileSync(path, bytes);
  return JSON.parse(bytes);
}

export function vectors(directory) {
  const groups = [];
  for (const mode of Object.keys(digests)) {
    const prompt = load(directory, mode, "prompt");
    const answers = load(directory, mode, "expectedResults");
    assert.equal(prompt.algorithm, "ML-DSA");
    assert.equal(prompt.revision, "FIPS204");
    assert.equal(prompt.mode, mode);
    assert.equal(prompt.vsId, answers.vsId);
    for (const group of prompt.testGroups) {
      if (!["ML-DSA-44", "ML-DSA-65"].includes(group.parameterSet)) continue;
      if (mode !== "keyGen" && (group.signatureInterface !== "external" || group.preHash !== "pure")) continue;
      const answer = answers.testGroups.find(item => item.tgId === group.tgId);
      assert.equal(answer.tests.length, group.tests.length);
      const tests = group.tests.map(test => ({
        ...test, expected: answer.tests.find(item => item.tcId === test.tcId),
      }));
      assert.ok(tests.every(test => test.expected));
      groups.push({ ...group, mode, tests });
    }
  }
  return groups;
}

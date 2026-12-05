#!/usr/bin/env node
// Run a pinned fictional regression, retaining a local test evidence manifest.
// Never uploads results and never accepts arbitrary paths/commands.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const catalog = JSON.parse(readFileSync(new URL("../tests/regression-lab/cases.json", import.meta.url), "utf8"));
const id = process.argv[2] || "";
const selected = catalog.cases.find(entry => entry.id === id);
if (!/^[a-z0-9-]+$/.test(id) || !selected) {
  console.error("Use: make reproduce CASE=<name>. Available: " + catalog.cases.map(c => c.id).join(", "));
  process.exit(2);
}
// Unique per-run directory prevents stale outputs without deleting history.
const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
const relativeDir = join("test-artifacts", "regression-lab", id, runId);
const dir = join(root, relativeDir);
mkdirSync(join(dir, "generated"), { recursive: true });
const outFile = openSync(join(dir, "stdout.log"), "w");
const errFile = openSync(join(dir, "stderr.log"), "w");
const startedAt = new Date().toISOString();
const start = performance.now();
const args = ["tools/qred-dev.mjs", "reproduce", id];
console.log("Reproducing " + id + " from the committed fictional fixture catalog.");
console.log("Local evidence directory: " + relativeDir);
const child = spawn(process.execPath, args, {
  cwd: root,
  env: { ...process.env, QRED_TEST_ARTIFACT_DIR: join(dir, "generated") },
  stdio: ["inherit", "pipe", "pipe"]
});
child.stdout.on("data", data => { writeSync(outFile, data); process.stdout.write(data); });
child.stderr.on("data", data => { writeSync(errFile, data); process.stderr.write(data); });
child.on("error", error => { console.error("Regression runner failed to launch: " + error.message); });
child.on("close", (code, signal) => {
  closeSync(outFile); closeSync(errFile);
  const git = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" });
  const report = {
    schema: "qred-regression-evidence-v1", case_id: id, description: selected.expected,
    fixture: selected.fixture, provenance: selected.provenance,
    command: ["node", ...args], commit: git.status === 0 ? git.stdout.trim() : "unavailable",
    started_at: startedAt, duration_ms: Math.round(performance.now() - start),
    result: code === 0 && !signal ? "pass" : "fail", exit_code: code, signal: signal || null,
    node_major: Number(process.versions.node.split(".")[0]),
    evidence: ["stdout.log", "stderr.log", "generated/"]
  };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("\nLocal reproduction " + report.result + ": " + join(relativeDir, "summary.json"));
  if (report.result !== "pass") process.exitCode = code || 1;
});

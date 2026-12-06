#!/usr/bin/env node
// Explicit local benchmark runner: run the same mandatory assertions, serially,
// in an isolated artifact directory. Never run this automatically from CI.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { root, inventory, plan, fastFiles } from "./selection.mjs";

export function validateProfiles(profiles = plan.benchmarks, data = inventory) {
  const names = Object.keys(profiles);
  if (!names.length) throw Error("Missing benchmark profiles");
  const suites = new Set(), envs = new Set();
  const fast = new Set(fastFiles(data, plan));
  for (const [name, profile] of Object.entries(profiles)) {
    if (!/^[a-z0-9-]+$/.test(name) || name === "all" || name === "list" ||
        !data.suites.vitest.includes("frontend/" + profile.suite) ||
        !fast.has(profile.suite) || !profile.suite.endsWith(".regression.test.js") ||
        !/^QRED_[A-Z_]+$/.test(profile.env) ||
        !["file", "directory"].includes(profile.output) ||
        !["cases", "photoResults"].includes(profile.records) ||
        !Number.isSafeInteger(profile.expectedRecords) || profile.expectedRecords < 1 ||
        suites.has(profile.suite) || envs.has(profile.env)) {
      throw Error("Invalid benchmark profile: " + name);
    }
    suites.add(profile.suite);
    envs.add(profile.env);
  }
  return names;
}

export function benchmarkReportComplete(profile, report) {
  const records = report?.[profile.records];
  return Boolean(Array.isArray(records) && records.length === profile.expectedRecords &&
    records.every(record => record && Number.isFinite(record.elapsedMs) && record.elapsedMs >= 0) &&
    (profile.output !== "directory" || report.completed === true));
}

function runBenchmark(name) {
  const profile = plan.benchmarks[name];
  const base = join(root, "test-artifacts", "benchmarks");
  mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(join(base, name + "-"));
  const reportPath = join(directory, "results.json");
  const env = { ...process.env };
  // Never inherit report destinations from another run.
  for (const entry of Object.values(plan.benchmarks)) delete env[entry.env];
  env[profile.env] = profile.output === "directory" ? directory : reportPath;
  const args = ["node_modules/vitest/vitest.mjs", "run", profile.suite,
    "--minWorkers=1", "--maxWorkers=1", "--reporter=verbose"];
  console.log("Benchmark " + name + " -> " + directory);
  const result = spawnSync(process.execPath, args, { cwd: join(root, "frontend"), env, stdio: "inherit" });
  let reportComplete = false;
  try { reportComplete = benchmarkReportComplete(profile, JSON.parse(readFileSync(reportPath, "utf8"))); }
  catch { /* A missing/incomplete report is never a successful benchmark. */ }
  const passed = !result.error && result.status === 0 && reportComplete;
  writeFileSync(join(directory, "summary.json"), JSON.stringify({
    name, suite: profile.suite, status: passed ? "passed" : "failed",
    exitCode: result.status, signal: result.signal, reportComplete,
    report: "results.json", note: "Synthetic single-run observations, not physical camera results or a statistical speed comparison.",
  }, null, 2) + "\n");
  if (!passed) throw Error("Benchmark failed or incomplete: " + directory);
  console.log("Report: " + reportPath);
}

function main(args) {
  const names = validateProfiles();
  if (args.length > 1) throw Error("Choose one benchmark or all");
  const name = args[0] || "list";
  if (name === "list") { console.log("Available benchmarks: " + names.join(", ") + ", all"); return; }
  if (name === "all") { for (const id of names) runBenchmark(id); return; }
  if (!Object.hasOwn(plan.benchmarks, name)) throw Error("Unknown benchmark: " + name);
  runBenchmark(name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

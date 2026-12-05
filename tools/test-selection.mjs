#!/usr/bin/env node
// Shell-free execution of the shared, checked-in test plan.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const inventory = JSON.parse(readFileSync(join(root, "tests/inventory.json"), "utf8"));
export const plan = JSON.parse(readFileSync(join(root, "tests/selection.json"), "utf8"));
const runners = ["vitest", "pytest", "node-test", "python-unittest"];
const dimensions = { feature: "features", level: "levels", resource: "resources" };

export function selectSuites(filters = {}, data = inventory) {
  for (const [key, value] of Object.entries(filters)) {
    if (!Object.hasOwn(dimensions, key) || !data.taxonomy[dimensions[key]].includes(value)) throw Error("Unknown " + key + ": " + value);
  }
  return Object.fromEntries(runners.map(runner => [runner, data.suites[runner].filter(path => {
    const classification = data.classifications[path];
    if (!classification) throw Error("Missing classification: " + path);
    return Object.entries(filters).every(([key, value]) => classification[dimensions[key]].includes(value));
  })]));
}

export function parseFilters(args) {
  const filters = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2), value = args[i + 1];
    if (!args[i].startsWith("--") || !Object.hasOwn(dimensions, key) || value === undefined || Object.hasOwn(filters, key)) throw Error("Invalid or repeated test filter: " + args[i]);
    filters[key] = value;
  }
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ""));
}

export function fastFiles(data = inventory, selection = plan) {
  const expensive = new Set([
    ...Object.values(selection.heavy).flatMap(args => args.filter(arg => arg.endsWith(".test.js"))),
    ...selection.watermark, selection.ocr.file,
  ]);
  return data.suites.vitest.map(path => path.slice("frontend/".length)).filter(path => !expensive.has(path));
}

export function vitestBatches(paths, selection = plan) {
  const regular = paths.filter(path => path !== "frontend/" + selection.ocr.file).map(path => path.slice("frontend/".length));
  const batches = regular.length ? [regular] : [];
  if (paths.includes("frontend/" + selection.ocr.file)) batches.push([selection.ocr.file, ...selection.ocr.workerArgs]);
  return batches;
}

function named(group, name) {
  if (!Object.hasOwn(group, name)) throw Error("Unknown test partition: " + name);
  return group[name];
}

export function ciArgs(kind, args = [], data = inventory, selection = plan) {
  if (selection.schema !== 1) throw Error("Unknown test selection schema");
  const [name, ...extra] = args;
  if (extra.length) throw Error("Unexpected CI arguments");
  if (kind === "fast") {
    const files = fastFiles(data, selection);
    if (!files.length) throw Error("Empty fast suite");
    if (name === undefined) return { runner: "vitest", args: files };
    const shard = name.replace(/^--shard=/, "");
    if (!selection.fastShards.includes(shard)) throw Error("Unknown fast shard: " + name);
    return { runner: "vitest", args: [...files, "--shard=" + shard] };
  }
  if (kind === "watermark" && name === undefined) return { runner: "vitest", args: selection.watermark };
  if (kind === "heavy") return { runner: "vitest", args: named(selection.heavy, name) };
  if (kind === "ocr") return { runner: "vitest", args: [selection.ocr.file, ...selection.ocr.workerArgs, "--testNamePattern=" + named(selection.ocr.groups, name)] };
  if (kind === "e2e") return { runner: "pytest", args: named(selection.e2e, name) };
  throw Error("Unknown CI suite: " + kind);
}

function runCi(kind, args) {
  const selected = ciArgs(kind, args);
  if (!selected.args.length) throw Error("Empty CI selection");
  const [executable, argv, cwd] = selected.runner === "vitest"
    ? [process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...selected.args], join(root, "frontend")]
    : [process.env.QRED_PYTHON || (process.platform === "win32" ? "python" : "python3"), ["-m", "pytest", "-v", "--tb=short", "--durations=10", ...selected.args], root];
  console.log("> " + executable + " " + JSON.stringify(argv));
  const result = spawnSync(executable, argv, { cwd, stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("Selected tests failed (exit " + (result.status ?? "signal") + ")");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode, kind, ...args] = process.argv.slice(2);
    if (mode !== "ci") throw Error("Usage: test-selection.mjs ci fast|heavy|ocr|watermark|e2e [partition]");
    runCi(kind, args);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

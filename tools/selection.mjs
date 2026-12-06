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

// Test paths must be complete inventoried paths, not arbitrary CLI fragments.
const vitestFile = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/;

export function isVitestFile(arg) {
  return typeof arg === "string" && vitestFile.test(arg) && !arg.split("/").some(part => part === ".." || part === ".");
}

export function heavyFiles(args) {
  if (!Array.isArray(args) || !args.length) throw Error("Empty heavy selector");
  const patternIndex = args.indexOf("-t");
  const files = patternIndex < 0 ? args : args.slice(0, patternIndex);
  if (!files.length || !files.every(isVitestFile)) throw Error("Invalid heavy Vitest file selector");
  if (patternIndex >= 0) {
    if (files.length !== 1 || args.length !== patternIndex + 2 || typeof args.at(-1) !== "string" || !args.at(-1).trim()) throw Error("Invalid heavy test-name selector");
    new RegExp(args.at(-1));
  }
  return files;
}

export function repositoryNodeArgs(paths = inventory.suites["node-test"], data = inventory) {
  if (!Array.isArray(paths) || !paths.length || new Set(paths).size !== paths.length ||
      paths.some(path => !data.suites["node-test"].includes(path))) throw Error("Invalid repository Node test selection");
  return ["--test", ...paths];
}

export function validateExecutionPlan(data = inventory, selection = plan) {
  const known = new Set(data.suites.vitest.map(path => path.slice("frontend/".length)));
  // Vitest CLI filters are substring matches. Prevent two inventoried paths
  // from aliasing each other when selected by their full frontend-relative path.
  for (const file of known) {
    if (!isVitestFile(file)) throw Error("Invalid Vitest file path: " + file);
    if ([...known].some(other => other !== file && other.includes(file))) throw Error("Ambiguous Vitest path filter: " + file);
  }
  function requireFile(file, label) {
    if (!known.has(file)) throw Error("Unknown test file in " + label + ": " + file);
  }
  const splitFile = "src/pdfWatermark.test.js";
  const splitGroups = ["watermark-layout", "watermark-render", "watermark-footer"];
  for (const [name, args] of Object.entries(selection.heavy)) {
    const files = heavyFiles(args);
    for (const file of files) requireFile(file, name);
    if (args.includes("-t") !== splitGroups.includes(name) ||
        (splitGroups.includes(name) && files[0] !== splitFile)) throw Error("Unexpected heavy test-name filter: " + name);
  }
  if (!selection.watermark.length || !selection.watermark.every(isVitestFile)) throw Error("Invalid watermark gate selection");
  for (const file of selection.watermark) requireFile(file, "watermark");
  requireFile(selection.ocr.file, "ocr");
  if (JSON.stringify(selection.ocr.workerArgs) !== JSON.stringify(["--minWorkers=1", "--maxWorkers=1"])) throw Error("OCR acceptance must retain one worker");
  for (const pattern of Object.values(selection.ocr.groups)) {
    if (typeof pattern !== "string" || !pattern.trim()) throw Error("Empty OCR shard pattern");
    new RegExp(pattern);
  }
  const browserFiles = new Set(data.suites.pytest);
  for (const [name, profile] of Object.entries(selection.profiles)) {
    if (!Array.isArray(profile.vitest) || !profile.vitest.length || !Array.isArray(profile.pytest) || !profile.pytest.length) throw Error("Empty local profile: " + name);
    const files = profile.vitest.filter(isVitestFile);
    for (const file of files) requireFile(file, "profile " + name);
    const flags = profile.vitest.filter(arg => !isVitestFile(arg));
    const expectedFlags = files.includes(selection.ocr.file) ? selection.ocr.workerArgs : [];
    if (!files.length || new Set(files).size !== files.length ||
        JSON.stringify(flags) !== JSON.stringify(expectedFlags) ||
        (expectedFlags.length && files.length !== 1)) throw Error("Invalid profile Vitest selectors: " + name);
    if (new Set(profile.pytest).size !== profile.pytest.length ||
        profile.pytest.some(path => !browserFiles.has(path))) throw Error("Unknown or duplicate browser profile file: " + name);
  }
  // The real pytest collection guard checks all node IDs and the inventory.
  // Also reject switches capable of weakening the configured partition runs.
  for (const [name, args] of Object.entries(selection.e2e)) {
    if (!Array.isArray(args) || !args.length) throw Error("Empty browser partition: " + name);
    let targets = 0;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (typeof arg !== "string") throw Error("Invalid browser selector: " + name);
      if (arg === "-k") {
        if (typeof args[++i] !== "string" || !args[i].trim()) throw Error("Empty browser keyword filter: " + name);
      } else if (arg.startsWith("--ignore=")) {
        if (!browserFiles.has(arg.slice("--ignore=".length))) throw Error("Unknown ignored browser file: " + arg);
      } else if (arg === "tests" || browserFiles.has(arg.split("::")[0])) {
        targets++;
      } else {
        throw Error("Unsupported browser partition argument: " + arg);
      }
    }
    if (!targets) throw Error("No browser test targets: " + name);
  }
  return true;
}

export function fastFiles(data = inventory, selection = plan) {
  const expensive = new Set([
    ...Object.values(selection.heavy).flatMap(heavyFiles),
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
  if (kind === "repository-node" && name === undefined) return { runner: "node-test", args: repositoryNodeArgs(data.suites["node-test"], data) };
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
    : selected.runner === "node-test"
      ? [process.execPath, selected.args, root]
      : [process.env.QRED_PYTHON || (process.platform === "win32" ? "python" : "python3"), ["-m", "pytest", "-v", "--tb=short", "--durations=10", ...selected.args], root];
  console.log("> " + executable + " " + JSON.stringify(argv));
  const result = spawnSync(executable, argv, { cwd, stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("Selected tests failed (exit " + (result.status ?? "signal") + ")");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode, kind, ...args] = process.argv.slice(2);
    if (mode !== "ci") throw Error("Usage: selection.mjs ci fast|heavy|ocr|watermark|e2e|repository-node [partition]");
    runCi(kind, args);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

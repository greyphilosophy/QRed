#!/usr/bin/env node
// Local-only test runner for QRed. Never sends documents or diagnostics anywhere.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inventory, plan, selectSuites, parseFilters, vitestBatches, repositoryNodeArgs } from "./selection.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const frontend = join(root, "frontend");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const command = process.argv[2] || "help";
const caseName = process.argv[3] || "";
// Single, validated allowlist shared with the regression artifact runner.
const catalog = JSON.parse(readFileSync(new URL("../tests/regression-lab/cases.json", import.meta.url), "utf8"));
const TEST_CASES = Object.freeze(Object.fromEntries(catalog.cases.map(({ id, kind, args }) =>
  [id, { kind, args }])));


function checkProgram(executable, args = ["--version"]) {
  const result = spawnSync(executable, args, { cwd: root, encoding: "utf8", timeout: 15000 });
  return result.status === 0 ? (result.stdout || result.stderr || "").trim() : null;
}

function python() {
  if (process.env.QRED_PYTHON) return process.env.QRED_PYTHON;
  for (const bin of ["python3", "python"]) if (checkProgram(bin)) return bin;
  return "python3";
}
const py = python();

function doctor() {
  const problems = [];
  console.log("Node: " + process.version);
  const nodePin = readFileSync(join(root, ".node-version"), "utf8").trim();
  if (process.versions.node !== nodePin) problems.push("Use Node " + nodePin + " (CI baseline).");
  const pyVersion = checkProgram(py);
  console.log("Python (" + py + "): " + (pyVersion || "not found"));
  const pythonPin = readFileSync(join(root, ".python-version"), "utf8").trim();
  if (pyVersion !== "Python " + pythonPin) problems.push("Use Python " + pythonPin + " or set QRED_PYTHON.");
  for (const name of ["pdftoppm", "pdftotext"]) {
    const version = checkProgram(name, ["-v"]);
    console.log(name + ": " + (version ? "found" : "missing"));
    if (!version) problems.push("Install Poppler (" + name + ").");
  }
  const dependencies = existsSync(join(frontend, "node_modules", "vitest"));
  console.log("Frontend packages: " + (dependencies ? "present" : "missing"));
  if (!dependencies) problems.push("Run npm ci --prefix frontend.");
  const browser = checkProgram(py, ["-c",
    "import pathlib; from playwright.sync_api import sync_playwright; p = sync_playwright().start(); print(pathlib.Path(p.chromium.executable_path).is_file()); p.stop()"]);
  console.log("Playwright Chromium: " + (browser === "True" ? "present" : "missing"));
  if (browser !== "True") problems.push("Install requirements.txt and run python -m playwright install chromium.");
  if (problems.length) {
    console.error("\nEnvironment needs attention:\n- " + problems.join("\n- "));
    return 1;
  }
  console.log("\nEnvironment looks ready.");
  return 0;
}

function run(executable, args, cwd = root, env = process.env) {
  console.log("\n> " + executable + " " + args.join(" "));
  const result = spawnSync(executable, args, { cwd, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(executable + " exited with status " + (result.status ?? "unknown"));
}
function lint() { run(npm, ["run", "lint", "--prefix", "frontend"]); }
function unit(args = []) { run(npm, ["test", "--prefix", "frontend", "--", ...args]); }
function build() { run(npm, ["run", "build", "--prefix", "frontend"]); }
function repositoryChecks(paths = inventory.suites["node-test"]) {
  if (paths.length) run(process.execPath, repositoryNodeArgs(paths));
}
function pythonChecks(paths) {
  if (paths.length) run(py, ["tools/ci/repository_checks.py", ...paths]);
}
function fast() { lint(); repositoryChecks(); run(npm, ["run", "test:fast", "--prefix", "frontend"]); }
async function runSelected(selected) {
  if (!Object.values(selected).flat().length) throw Error("No automated suites match the filters");
  repositoryChecks(selected["node-test"]);
  pythonChecks(selected["python-unittest"]);
  for (const args of vitestBatches(selected.vitest)) unit(args);
  if (selected.pytest.length) { build(); await browser(selected.pytest); }
}
async function profile(name) {
  const selected = plan.profiles[name];
  unit(selected.vitest); build(); await browser(selected.pytest);
}

async function browser(args) {
  if (!existsSync(join(frontend, "build", "index.html"))) build();
  const url = "http://127.0.0.1:3000";
  const preview = spawn(process.execPath,
    ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", "3000", "--strictPort"],
    { cwd: frontend, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "", startupError = null;
  preview.on("error", error => { startupError = error; });
  for (const stream of [preview.stdout, preview.stderr]) {
    stream.on("data", data => { logs = (logs + String(data)).slice(-4000); });
  }
  try {
    let ready = false;
    for (let i = 0; i < 45; i++) {
      if (startupError || preview.exitCode !== null) break;
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(900) });
        if (response.ok) { ready = true; break; }
      } catch { /* not listening yet */ }
      await sleep(400);
    }
    if (!ready) throw new Error("Local preview did not start on " + url + ": " + (startupError?.message || logs));
    run(py, ["-m", "pytest", "-v", "--tb=short", ...args], root, { ...process.env, QRED_BASE_URL: url });
  } finally {
    if (preview.exitCode === null && !preview.killed) preview.kill("SIGTERM");
  }
}

async function main() {
  switch (command) {
    case "doctor": process.exitCode = doctor(); return;
    case "fast": fast(); return;
    case "full":
      lint();
      run(py, ["tools/ci/verify_e2e_partitions.py"]);
      await runSelected(selectSuites()); return;
    case "ocr": await profile("ocr"); return;
    case "scanner": await profile("scanner"); return;
    case "list":
    case "select": {
      const filters = parseFilters(process.argv.slice(3));
      const selected = selectSuites(filters);
      if (command === "list") {
        for (const [runner, paths] of Object.entries(selected)) {
          console.log(runner + ": " + paths.length);
          for (const path of paths) console.log("  " + path);
        }
        return;
      }
      if (!Object.keys(filters).length) throw Error("Specify FEATURE, LEVEL or RESOURCE; use check-full for all automated suites.");
      await runSelected(selected); return;
    }
    case "reproduce": {
      const selected = TEST_CASES[caseName];
      if (!selected) throw new Error("Unknown or missing CASE '" + caseName + "'. Choose: " + Object.keys(TEST_CASES).join(", "));
      if (selected.kind === "unit") unit(selected.args);
      else { build(); await browser(selected.args); }
      return;
    }
    default:
      console.log("Usage: node tools/qred-dev.mjs doctor|fast|full|ocr|scanner|reproduce <case>|list|select [--feature NAME --level NAME --resource NAME]");
      console.log("Reproduction cases: " + Object.keys(TEST_CASES).join(", "));
  }
}
main().catch(error => { console.error("QRed developer check failed: " + error.message); process.exitCode = 1; });

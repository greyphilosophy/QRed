#!/usr/bin/env node
// Local-only test runner for QRed. Never sends documents or diagnostics anywhere.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const frontend = join(root, "frontend");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const command = process.argv[2] || "help";
const caseName = process.argv[3] || "";
const TEST_CASES = Object.freeze({
  "black-banner": { kind: "unit", args: ["src/qr/blackBanner.integration.test.js"] },
  "curved-photo": { kind: "unit", args: ["src/qr/decodePhoto.integration.test.js"] },
  "pale-watermark": { kind: "unit", args: ["src/qr/watermarkReadability.acceptance.test.js"] },
  "ocr-acceptance": { kind: "unit", args: ["src/verifier/sealingOcr.acceptance.test.js", "--minWorkers=1", "--maxWorkers=1"] },
  "exact-pdf": { kind: "browser", args: ["tests/test_exact_pdf_verification.py"] },
  "scanner-handoff": { kind: "browser", args: ["tests/test_scan_recovery_integration.py"] },
});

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
  if (Number(process.versions.node.split(".")[0]) !== 24) problems.push("Use Node 24 (CI baseline).");
  const pyVersion = checkProgram(py);
  console.log("Python (" + py + "): " + (pyVersion || "not found"));
  if (!pyVersion || !/Python 3\.12\./.test(pyVersion)) problems.push("Use Python 3.12 or set QRED_PYTHON.");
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
function fast() { lint(); run(npm, ["run", "test:fast", "--prefix", "frontend"]); }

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
    case "full": lint(); unit(); build(); await browser([]); return;
    case "ocr":
      unit(["src/verifier/sealingOcr.acceptance.test.js", "--minWorkers=1", "--maxWorkers=1"]);
      build(); await browser(["tests/test_sealing_ocr_acceptance.py", "tests/test_exact_pdf_verification.py"]); return;
    case "scanner":
      unit(["src/qr/decodePhoto.integration.test.js", "src/qr/blackBanner.integration.test.js",
        "src/qr/watermarkReadability.acceptance.test.js", "src/qr/pageAlignedRecovery.test.js"]);
      build(); await browser(["tests/test_scan_recovery_integration.py", "tests/test_workshop_photos.py",
        "tests/test_scanner_workflow.py"]); return;
    case "reproduce": {
      const selected = TEST_CASES[caseName];
      if (!selected) throw new Error("Unknown or missing CASE '" + caseName + "'. Choose: " + Object.keys(TEST_CASES).join(", "));
      if (selected.kind === "unit") unit(selected.args);
      else { build(); await browser(selected.args); }
      return;
    }
    default:
      console.log("Usage: node tools/qred-dev.mjs doctor|fast|full|ocr|scanner|reproduce <case>");
      console.log("Reproduction cases: " + Object.keys(TEST_CASES).join(", "));
  }
}
main().catch(error => { console.error("QRed developer check failed: " + error.message); process.exitCode = 1; });

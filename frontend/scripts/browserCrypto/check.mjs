// Build a self-contained test page outside the app, then run it offline.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { revision, vectors } from "./vectors.mjs";

const dir = import.meta.dirname;
const root = resolve(dir, "../../..");
const flags = new Map([[undefined, "mldsa"], ["--candidate", "geomys"], ["--probe-ml-dsa", "probe"]]);
const target = flags.get(process.argv[2]);
assert.ok(target && process.argv.length <= 3, "Usage: node check.mjs [--candidate | --probe-ml-dsa]");
const candidate = target === "geomys";
const profile = { mldsa: "off", geomys: "v1.0.1", probe: "v1.26.0" }[target];
const playwright = await import(process.env.QRED_PLAYWRIGHT
  ? pathToFileURL(resolve(process.env.QRED_PLAYWRIGHT, "index.mjs")).href : "playwright");
const out = join(root, "test-artifacts/browser-crypto", target);
mkdirSync(out, { recursive: true });
const html = join(out, "index.html"), evidence = join(out, "evidence.json");
for (const file of [html, evidence]) rmSync(file, { force: true });
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = path => readFileSync(path, "utf8");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const env = { ...process.env, GOTOOLCHAIN: "local", GOENV: "off", GOFLAGS: "", GOWORK: "off", GOPROXY: "off",
  GOOS: "js", GOARCH: "wasm", CGO_ENABLED: "0", GOFIPS140: profile };
const go = (...args) => execFileSync("go", args, { cwd: dir, encoding: "utf8", env }).trim();
const goroot = go("env", "GOROOT");
if (!candidate) assert.equal(go("env", "GOVERSION"), "go1.27.5");
const archives = {
  geomys: ["v1.0.1.zip", "0a9bfccef9f8011257e3303788d3420dee2677b2ceafc38b81450cc60799d007"],
  probe: ["v1.26.0-cd900eea.zip", "9d85129ac28dfceee1634777673d2f712557d16da31534e608dd36a507be2912"],
};
if (archives[target]) {
  const [file, digest] = archives[target];
  assert.equal(sha(readFileSync(join(goroot, "lib/fips140", file))), digest, "CMVP security policy, section 11");
}
const wasmPath = join(out, "reference.wasm");
go("build", "-trimpath", ...(candidate ? ["-tags", "candidate"] : []), "-o", wasmPath, ".");
if (candidate) assert.match(go("version", "-m", wasmPath), /build\s+GOFIPS140=v1\.0\.1$/m);
const wasm = readFileSync(wasmPath);
const wasmHash = sha(wasm);
const [bundle] = await build({
  configFile: false, publicDir: false, root: dir,
  build: { write: false, rollupOptions: { external: ["qrcode/lib/renderer/png"] },
    lib: { entry: join(dir, "checks.js"), formats: ["iife"], name: "browserChecks" } },
});
const workerSource = read(join(goroot, "lib/wasm/wasm_exec.js")) + "\n" + bundle.output[0].code;
const inputs = { target, wasmHash, wasm: wasm.toString("base64") };
if (target === "mldsa") {
  inputs.groups = vectors(out);
  inputs.registry = read(join(root, "frontend/public/registry/issuers.jws")).trim();
}
const provenance = {
  target, commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain"),
  wasmHash, workerHash: sha(workerSource), lockHash: sha(readFileSync(join(root, "frontend/package-lock.json"))),
  ...(archives[target] ? { moduleArchive: archives[target][1] } : { acvp: revision, registryHash: sha(inputs.registry) }),
  validatedDeployment: false,
};
const payload = JSON.stringify({ workerSource, inputs, provenance }).replaceAll("<", "\\u003c");
writeFileSync(html, read(join(dir, "page.html")).replace('id="inputs">', () => 'id="inputs">' + payload));

async function testBrowser(engine) {
  const browser = await playwright[engine].launch(engine === "chromium" ? { executablePath: process.env.QRED_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    let network = false;
    await page.context().route(/^https?:/, route => { network = true; return route.abort(); });
    await page.goto(pathToFileURL(html).href);
    await page.waitForSelector("button:enabled, body[data-result]", { timeout: 20000 });
    await page.context().setOffline(true);
    if (await page.getByRole("button").isEnabled()) await page.getByRole("button").click();
    await page.waitForSelector("body[data-result]", { timeout: 100000 });
    const result = JSON.parse(await page.locator("#result").textContent());
    assert.equal(network, false, "unexpected network request");
    assert.equal(result.target, target);
    return { engine, browser: browser.version(), offline: true, ...result };
  } finally {
    await browser.close();
  }
}

const results = [];
for (const engine of ["chromium", "firefox", "webkit"]) {
  const result = await testBrowser(engine);
  results.push(result);
  console.log(JSON.stringify(result));
}
writeFileSync(evidence, JSON.stringify(results, null, 2) + "\n");
for (const result of results) assert.equal(result.passed, true, result.engine + " failed at " + result.stage);

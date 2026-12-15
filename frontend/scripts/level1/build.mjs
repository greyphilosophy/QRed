// Build from a separately reviewed toolchain. Write all compiler outputs to test-artifacts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";

const dir = import.meta.dirname;
const frontend = resolve(dir, "../..");
const root = resolve(frontend, "..");
const app = process.argv[2] === "--app";
const managed = process.argv[2] === "--managed";
const authority = process.argv[2] === "--authority";
const offline = authority || managed || process.argv[2] === "--offline";
assert(process.argv.length === (offline || app ? 3 : 2), "Choose --app, --offline, --managed or --authority");
const reviewFolder = process.env.QRED_REVIEW_TEST === "1" ? "test-artifacts/level1-managed-test" : "test-artifacts/level1-managed";
const out = join(root, app ? "test-artifacts/level1-app" : authority ? "test-artifacts/level1-authority" : managed ? reviewFolder : offline ? "test-artifacts/level1-offline" : "test-artifacts/browser-level1");
const site = join(out, "site");
for (const name of ["evidence.json", "build.json", "QRed-Install.html", "QRed-Authority.html", "QRed-Offline-Verifier.html", "QRed-Review.html", "QRed-Template.txt", "QRed-Release.txt", "QRed-PDF.qred"]) rmSync(join(out, name), { force: true });
const sha = data => createHash("sha256").update(data).digest("hex");
const read = path => readFileSync(path, "utf8");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
assert(process.env.QRED_GEOMYS_ROOT, "Supply the reviewed Geomys Wasm toolchain in QRED_GEOMYS_ROOT");
const goroot = resolve(process.env.QRED_GEOMYS_ROOT);
const archive = sha(readFileSync(join(goroot, "lib/fips140/v1.0.1.zip")));
assert.equal(archive, "0a9bfccef9f8011257e3303788d3420dee2677b2ceafc38b81450cc60799d007", "CMVP 5247 section 11.1");
const runtime = read(join(goroot, "lib/wasm/wasm_exec.js"));
assert.equal(sha(runtime), "42b4f9ca09a059c0415df86ccca099d2d1d9496969e95fb3424185dd2148ff1e", "Wasm runtime");
const env = { ...process.env, GOROOT: goroot, GOTOOLCHAIN: "local", GOENV: "off", GOFLAGS: "", GOWORK: "off",
  GOPROXY: "off", GOEXPERIMENT: "", CGO_ENABLED: "0", GOOS: "js", GOARCH: "wasm", GOFIPS140: "v1.0.1" };
const go = (...args) => execFileSync(join(goroot, "bin/go"), args, { cwd: dir, env, encoding: "utf8" }).trim();
assert.equal(go("env", "GOVERSION"), "go1.26.7");
mkdirSync(out, { recursive: true });
const overlay = join(out, "caller.json");
const extra = join(goroot, "src/crypto/qredindicator/read.go");
assert(!existsSync(join(goroot, "src/crypto/qredindicator")), "Indicator caller must be a new package");
writeFileSync(overlay, JSON.stringify({ Replace: { [extra]: join(dir, "indicator/read.go") } }));
const binary = join(out, "services.wasm");
const variant = authority ? "-tags=release" : "-tags=verifyonly";
const selection = offline ? [variant] : [];
const tags = offline || app ? [...selection, "-buildvcs=false", "-a"] : [];
let provenance;
if (offline || app) {
  const selected = go("list", ...selection, "-overlay", overlay, "-f", "{{.Dir}}", "crypto/internal/fips140");
  provenance = JSON.parse(execFileSync("python", [join(dir, "offline/source.py"), goroot, selected], { encoding: "utf8" }));
}
go("build", "-trimpath", ...tags, "-overlay", overlay, "-o", binary, ".");
const info = go("version", "-m", binary);
for (const setting of ["GOARCH=wasm", "GOOS=js", "CGO_ENABLED=0", "GOFIPS140=v1.0.1"]) {
  assert(info.split("\n").some(line => line.trim() === "build\t" + setting), setting);
}
const wasm = readFileSync(binary);
assert.equal(WebAssembly.Module.customSections(new WebAssembly.Module(wasm), "fipsrelocinfo").length, 1);
const worker = runtime + "\n" + read(join(dir, "worker.js"));
const source = "export const source=" + JSON.stringify(wasm.toString("base64")) +
  ",worker=" + JSON.stringify(worker) + ",digest=" + JSON.stringify([...createHash("sha256").update(wasm).digest()]) + ";";
const artifact = () => ({
  name: "local-evaluation-services",
  resolveId(id) { if (id === "qred:level1-artifact") return "\0" + id; },
  load(id) { if (id === "\0qred:level1-artifact") return source; },
});
const evidence = { validatedDeployment: false, scope: "Local Ed25519 and SHA-256 evaluation", certificateReference: 5247,
  version: "v1.0.1", toolchain: go("env", "GOVERSION"), commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain"),
  hashes: { archive, runtime: sha(runtime), worker: sha(worker), wasm: sha(wasm),
    lock: sha(readFileSync(join(frontend, "package-lock.json"))) } };
if (app) {
  assert(provenance.toolchainSourceChecked, "Supply the reviewed toolchain source archive");
  const caller = go("list", ...tags, "-overlay", overlay, "-f", '{{join .GoFiles " "}}', ".");
  assert.equal(caller, "main.go private.go");
  evidence.scope = "QRed restricted in-app provider";
  evidence.provenance = provenance;
  evidence.caller = caller;
  evidence.goBuild = info.split("\n").slice(1).map(s => s.trim()).filter(Boolean);
  writeFileSync(join(out, "worker.js"), worker);
  writeFileSync(join(out, "NOTICE.txt"), [
    ["Go, including wasm_exec.js", "LICENSE"],
    ["Go crypto", "src/vendor/golang.org/x/crypto/LICENSE"],
    ["Go sys", "src/vendor/golang.org/x/sys/LICENSE"],
  ].map(([name, file]) => name + "\n" + read(join(goroot, file))).join("\n"));
} else if (offline) {
  const { standalone } = await import("./offline/build.mjs");
  evidence.provenance = provenance;
  const review = managed ? await (await import("./managed/prepare.mjs")).prepareReview(out, evidence) : null;
  await standalone({ artifact, evidence, out, goroot, info, go, tags, overlay, review, authority });
} else {
  const built = await build({
    root: frontend, configFile: join(frontend, "vite.config.js"),
    resolve: { alias: [{ find: "#qred-verification", replacement: join(dir, "provider.js") },
      { find: /^\.\.?\/(?:src\/)?localCrypto\.js$/, replacement: join(dir, "provider.js") }] },
    plugins: [artifact()], worker: { plugins: () => [artifact()] },
    build: { outDir: site, emptyOutDir: true },
  });
  const modules = built.output.flatMap(chunk => Object.keys(chunk.modules ?? {}));
  assert(modules.includes(join(dir, "provider.js")) && !modules.includes(join(frontend, "src/localCrypto.js")),
    "local provider must replace the default provider");
  const files = readdirSync(site, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
    .map(file => join(file.parentPath, file.name).slice(site.length + 1).replaceAll("\\", "/")).sort();
  const manifest = files.map(file => sha(readFileSync(join(site, file))) + "  " + file + "\n").join("");
  evidence.hashes.site = sha(manifest);
}
writeFileSync(join(out, "build.json"), JSON.stringify(evidence, null, 2) + "\n");
console.log("Local evaluation only", evidence);

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";

const dir = import.meta.dirname;
const frontend = resolve(dir, "../..");
const root = join(frontend, "..");
const x64 = process.argv[3] === "x64";
const out = join(root, "test-artifacts", x64 ? "browser-entropy-x64" : "browser-entropy");
const site = join(out, "site");
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const hashes = {
  provider: digest(join(process.argv[2], "fips.so")),
  guest: digest(join(out, "guest.tar")),
  registry: digest(join(frontend, "src/registry/archived-issuers.jws")),
  lock: digest(join(frontend, "package-lock.json")),
};
if (x64) {
  assert.equal(hashes.provider, "0ff616287f0ed4e583c41903f41d0b4448a98f96677b56aef062d3fa3500e276");
  hashes.installation = digest(join(process.argv[2], "fipsmodule.cnf"));
  assert.equal(hashes.installation, "0b89104a97532539e721b31e7820f578a89590285c1c601aa96a2ab241628001");
  for (const [file, expected] of Object.entries({
    box64: "21a021fd7f340df619191d7213be7000927c160d106bdd978e865cee4ff3f82d",
    "lscpu.bin": "db84807860a01e9c2b1af1f6077a76557b1109dace6ae8a70028b739b82eb83c",
    "libsmartcols.so.1": "f9424a20e04f35d07ffdf0f1a0577c290d461ba27473e550e0bcd71ff4960bea",
  })) {
    hashes[file] = digest(join(process.argv[2], file));
    assert.equal(hashes[file], expected, file);
  }
} else {
  assert.equal(hashes.provider, "d8757034258637ef4c52ad8b6e2e832f5fbb3d729c480ddbbdca008774d9d735");
}
const runtime = {
  "web.mjs": "ccdec27a04d1ad6439ed2aafce2cef2943b85384b41242b6c2c3cb739185fc90",
  "_chunks/core.mjs": "89964df580cfd84757be69612c7d9d0d8b7f78fd8bafb1aaad91722821071c92",
  "unkernel.wasm": "462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b",
};
for (const [file, expected] of Object.entries(runtime)) {
  assert.equal(digest(join(process.env.UNKERNEL_DIST, file)), expected, file);
}
const bundle = await build({
  root: frontend, configFile: false, publicDir: false, define: { "import.meta.env.QRED_X64": JSON.stringify(x64) },
  resolve: { alias: [{ find: "#qred-verification", replacement: join(dir, "provider.js") },
    { find: /^\.\.?\/(?:localCrypto|mlDsa)\.js$/, replacement: join(dir, "provider.js") }] },
  build: { outDir: site, emptyOutDir: true, lib: {
    entry: join(dir, "exercise.js"), name: "QRedExperiment", formats: ["iife"], fileName: () => "exercise.js",
  } },
});
const modules = [bundle].flat().flatMap(b => b.output.flatMap(chunk => Object.keys(chunk.modules ?? {})));
assert(modules.includes(join(dir, "provider.js")));
for (const file of ["localCrypto.js", "mlDsa.js"]) assert(!modules.includes(join(frontend, "src", file)));
mkdirSync(join(site, "_chunks"), { recursive: true });
for (const file of Object.keys(runtime)) copyFileSync(join(process.env.UNKERNEL_DIST, file), join(site, file));
copyFileSync(join(out, "guest.tar"), join(site, "guest.tar"));
copyFileSync(join(frontend, "src/registry/archived-issuers.jws"), join(site, "issuers.jws"));
writeFileSync(join(site, "index.html"), '<!doctype html><meta charset="utf-8"><title>QRed test</title>Evaluation only. Synthetic inputs. No FIPS validation.<script src="exercise.js"></script>');
hashes.exercise = digest(join(site, "exercise.js"));
hashes.index = digest(join(site, "index.html"));
const evidence = { target: process.argv[3], validatedDeployment: false, certificateReference: 5586, provider: "3.5.9",
  commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain"), hashes, runtime };
writeFileSync(join(out, "build.json"), JSON.stringify(evidence, null, 2) + "\n");

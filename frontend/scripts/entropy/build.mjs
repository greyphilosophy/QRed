import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";

const dir = import.meta.dirname;
const frontend = resolve(dir, "../..");
const root = join(frontend, "..");
const out = join(root, "test-artifacts/browser-entropy");
const site = join(out, "site");
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const hashes = {
  provider: digest(join(process.argv[2], "fips.so")),
  guest: digest(join(out, "guest.tar")),
  registry: digest(join(frontend, "public/registry/issuers.jws")),
  lock: digest(join(frontend, "package-lock.json")),
};
assert.equal(hashes.provider, "d8757034258637ef4c52ad8b6e2e832f5fbb3d729c480ddbbdca008774d9d735");
const runtime = {
  "web.mjs": "ccdec27a04d1ad6439ed2aafce2cef2943b85384b41242b6c2c3cb739185fc90",
  "_chunks/core.mjs": "89964df580cfd84757be69612c7d9d0d8b7f78fd8bafb1aaad91722821071c92",
  "unkernel.wasm": "462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b",
};
for (const [file, expected] of Object.entries(runtime)) {
  assert.equal(digest(join(process.env.UNKERNEL_DIST, file)), expected, file);
}
const bundle = await build({
  root: frontend, configFile: false, publicDir: false,
  resolve: { alias: [{ find: /^\.\.?\/(?:localCrypto|mlDsa)\.js$/, replacement: join(dir, "provider.js") }] },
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
copyFileSync(join(frontend, "public/registry/issuers.jws"), join(site, "issuers.jws"));
writeFileSync(join(site, "index.html"), '<!doctype html><meta charset="utf-8"><title>QRed test</title>Evaluation only. Synthetic inputs. No FIPS validation.<script src="exercise.js"></script>');
hashes.exercise = digest(join(site, "exercise.js"));
hashes.index = digest(join(site, "index.html"));
const evidence = { validatedDeployment: false, certificateReference: 5586, provider: "3.5.9",
  commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain"), hashes, runtime };
writeFileSync(join(out, "build.json"), JSON.stringify(evidence, null, 2) + "\n");

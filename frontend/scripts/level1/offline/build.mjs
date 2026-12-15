import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { build } from "vite";

const dir = import.meta.dirname, frontend = resolve(dir, "../../..");
const read = path => readFileSync(path, "utf8");
const sha = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding);
const escape = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function standalone({ artifact, evidence, out, goroot, info, go, tags, overlay, review, authority, installer = false }) {
  const caller = go("list", ...tags, "-overlay", overlay, "-f", "{{join .GoFiles \" \"}}", ".");
  assert.equal(caller, authority ? "main.go release.go" : "main.go verifyonly.go");
  assert(info.includes("build\t-tags=" + (authority ? "release" : "verifyonly")));
  const tool = authority ? "authority" : installer ? "distribution" : null;
  const base = tool ? resolve(dir, "..", tool) : dir;
  const entry = tool ? join(base, "app.js") : review?.entry ?? join(dir, "entry.js");
  const built = await build({
    root: frontend, configFile: false, publicDir: false, logLevel: "warn",
    resolve: { alias: [{ find: /^\.\/localCrypto\.js$/, replacement: resolve(dir, "../provider.js") }] },
    plugins: [artifact(), ...(review ? [review.plugin] : []), {
      name: "exclude-js-grouping-hash", enforce: "pre",
      resolveId(id) { if (id === "@noble/hashes/sha2.js") return "\0disabled-hash"; },
      load(id) {
        if (id === "\0disabled-hash") return "export function sha256(){throw new Error('Unsupported record')}";
      },
    }],
    build: { target: "es2022", write: false, minify: true, lib: { entry, formats: ["iife"], name: "QRed" } },
  });
  const output = [built].flat().flatMap(result => result.output);
  assert.equal(output.length, 1);
  const inputs = Object.keys(output[0].modules).map(id => id.startsWith("\0") ? id.slice(1) :
    relative(frontend, id).replaceAll("\\", "/")).sort();
  const allowed = new Set([
    ...(tool ? ["scripts/level1/" + tool + "/app.js", "scripts/level1/managed/policy.js",
      "scripts/level1/managed/template.js", "scripts/level1/managed/statement.js", "scripts/level1/managed/floor.js"] :
      review ? ["qred:review", "scripts/level1/managed/launch.js", "scripts/level1/managed/floor.js", "scripts/level1/managed/policy.js"] : ["scripts/level1/offline/entry.js"]),
    "qred:level1-artifact", "disabled-hash", "node_modules/@noble/ed25519/index.js",
    ...["provider", "invoke", "services", "offline/app", "offline/verify"].map(name => "scripts/level1/" + name + ".js"),
    ...["attestation", "authProviders", "byteCodec", "documentBundle", "documentRoot", "finalPdfReceiptFormat",
      "identityCodec", "localCryptoError", "ocrBaseline", "ocrBaselineCompact", "ocrBaselinePixels", "pageEvidence",
      "pdf/receiptBytes", "registry/identifiers", "sealCompression", "sealFormat", "signatureProfile"].map(name => "src/" + name + ".js"),
  ]);
  for (const path of inputs) assert(allowed.has(path), "Review unexpected verifier dependency " + path);
  for (const path of ["scripts/level1/provider.js", "qred:level1-artifact", "scripts/level1/offline/verify.js"]) assert(inputs.includes(path), path);
  const notices = [
    ["QRed", resolve(frontend, "../LICENSE")],
    ["Go, including wasm_exec.js", join(goroot, "LICENSE")],
    ["Go crypto", join(goroot, "src/vendor/golang.org/x/crypto/LICENSE")],
    ["@noble/ed25519", join(frontend, "node_modules/@noble/ed25519/LICENSE")],
  ].map(([name, path]) => name + "\n" + read(path)).join("\n\n");
  const script = output[0].code.replaceAll("\r\n", "\n");
  assert(!/<\/script|<!--/i.test(script));
  const source = read(join(base, "index.html"));
  const template = (review ? review.template(source) : source)
    .replace("__NOTICES__", () => escape(notices + (review ? "\n" + review.notices : ""))).replace("__SCRIPT__", () => script);
  const html = template.replace("__CSP__", sha(script, "base64"));
  assert.equal(html.split("<script>").length, 2);
  if (!review) writeFileSync(join(out, installer ? "QRed-Install.html" : authority ? "QRed-Authority.html" : "QRed-Offline-Verifier.html"), html);
  if (installer) {
    evidence.installer = { html: sha(html), script: sha(script), inputs };
    return;
  }
  if (!review && !authority) {
    await standalone({ artifact, evidence, out, goroot, info, go, tags, overlay, installer: true });
    const fixtures = await build({
      root: frontend, configFile: false, publicDir: false, logLevel: "warn",
      build: { target: "es2022", write: false, lib: { entry: join(dir, "examples.js"), formats: ["iife"], name: "Examples" } },
    });
    const [fixture] = [fixtures].flat().flatMap(result => result.output);
    assert(!/<\/script/i.test(fixture.code));
    writeFileSync(join(out, "examples.html"), "<!doctype html><meta charset=utf-8><script>" + fixture.code + "</script>");
  }
  if (!review) evidence.scope = authority ? "Isolated release signing evaluation" : "Offline public verification only";
  Object.assign(evidence, { node: process.version, caller, inputs,
    goBuild: info.split("\n").slice(1).map(s => s.trim()).filter(Boolean),
    toolchainReference: "https://github.com/geomys/go/commit/6e72b6add272ab1062a39d73026dd81ab87e2c94" });
  const tools = go("env", "GOTOOLDIR");
  Object.assign(evidence.hashes, {
    compiler: sha(readFileSync(join(tools, "compile"))), linker: sha(readFileSync(join(tools, "link"))),
    html: sha(html), script: sha(script), goBinary: sha(readFileSync(join(goroot, "bin/go"))),
    indicatorCaller: sha(read(resolve(dir, "../indicator/read.go"))) });
  if (review) {
    const { personalize } = await import("../managed/template.js");
    evidence.hashes.template = sha(template);
    const { launcher, request, metadata } = await personalize(Buffer.from(template), evidence, evidence.application.profile);
    Object.assign(evidence, metadata);
    writeFileSync(join(out, "QRed-Template.txt"), template);
    writeFileSync(join(out, "QRed-Review.html"), launcher);
    writeFileSync(join(out, "QRed-Release.txt"), request);
  }
}

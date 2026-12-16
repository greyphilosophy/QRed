// Include the release's public verification dependencies in the existing service worker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { loadEnv } from "vite";
import pdfjs from "pdfjs-dist/package.json" with { type: "json" };
import { OCR_ASSET_PATH } from "../src/ocrEngine.js";
import { pinLaunchAssets } from "./launchIntegrity.mjs";
import { resources } from "../src/restricted/assets.js";

const read = path => readFileSync("build" + path);
const hash = bytes => "sha256-" + createHash("sha256").update(bytes).digest("base64");
function digest(path) {
  const bytes = read(path);
  // Servers deliver the OCR model as a gzip file or decode it via Content-Encoding.
  return path.endsWith(".gz") ? hash(bytes) + " " + hash(gunzipSync(bytes)) : hash(bytes);
}
for (const path of ["/index.html", "/app/index.html", "/verifier.html", "/verify.htm"]) {
  writeFileSync("build" + path, pinLaunchAssets(read(path).toString(), digest));
}

const entries = {};
const assets = new Set();
for (const [url, path] of [["/", "/index.html"], ["/app/", "/app/index.html"], ["/verify.htm", "/verify.htm"]]) {
  entries[url] = digest(path);
  const list = read(path).toString().match(/name="qred-offline" content="([^"]+)"/)?.[1];
  assert(list, "Missing offline dependencies for " + url);
  for (const file of list.split(" ")) {
    assert(/^\/assets\/[\w.-]+\.(js|css)$/.test(file));
    assets.add(file);
  }
}
const profile = loadEnv("production", process.cwd()).VITE_QRED_CRYPTO_PROFILE;
if (profile === "verify") {
  const manifest = JSON.parse(read("/manifest.json"));
  manifest.name = "QRed — Verify Documents";
  manifest.description = "Check Ed25519 QRed seals and PDF receipts in this browser.";
  writeFileSync("build/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
}
entries["/manifest.json"] = digest("/manifest.json");

const output = readdirSync("build/assets").sort();
for (const prefix of ["photoScan.worker-", "pdf.worker.min-", "inkDiscovery.worker-"]) {
  const workers = output.filter(name => name.startsWith(prefix) && /\.m?js$/.test(name));
  assert.equal(workers.length, 1, prefix);
  assets.add("/assets/" + workers[0]);
}
for (const pin of resources(profile !== "restricted")) assets.add(pin.path);
for (const name of ["worker.min.js", "eng.traineddata.gz", "tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js"]) {
  assets.add(OCR_ASSET_PATH + "/" + name);
}
const { version } = pdfjs;
const base = "/pdfjs/" + version + "/";
assets.add(base + "offline.json");
const pdf = JSON.parse(read(base + "offline.json"));
assert(pdf.version === version && pdf.files.length && pdf.files.length <= 256);
for (const { path } of pdf.files) {
  assert(/^(cmaps|standard_fonts|wasm)\/[\w-]+\.(bcmap|pfb|ttf|wasm|js)$/.test(path));
  assets.add(base + path);
}

const release = { entries, files: Object.fromEntries([...assets].map(path => [path, digest(path)])) };
const template = read("/sw.js").toString();
const marker = "const RELEASE = null;";
assert(template.includes(marker), "Missing service worker release marker");
writeFileSync("build/sw.js", template.replace(marker, "const RELEASE = " + JSON.stringify(release) + ";"));

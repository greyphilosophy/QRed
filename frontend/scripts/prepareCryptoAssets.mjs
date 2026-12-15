import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { resources, checkBytes } from "../src/restricted/assets.js";
import { loadEnv } from "vite";
import verification from "../src/restricted/verification.json" with { type: "json" };
import pins from "../src/restricted/pins.json" with { type: "json" };

const root = resolve(import.meta.dirname, "..");
const read = name => readFile(join(root, name));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const runtime = await read("vendor/go/wasm_exec.js");
const notice = await read("vendor/go/NOTICE.txt");
assert.equal(digest(runtime), pins.runtime);
assert.equal(digest(notice), pins.notice);
for (const [name, hash] of Object.entries({ ...pins.caller, ...verification.caller })) {
  assert.equal(digest(await read("scripts/level1/" + name)), hash, "Review the Go caller and rebuild the module");
}
const profile = loadEnv("production", root).VITE_QRED_CRYPTO_PROFILE;
const assets = new Map();
for (const verify of [false, true]) {
  const [wasm, worker] = resources(verify);
  const binary = await read(verify ? "vendor/go/verify.wasm.gz" : "vendor/go/qred.wasm.gz");
  const bytes = gunzipSync(binary, { maxOutputLength: wasm.bytes });
  const bridge = Buffer.concat([runtime, Buffer.from("\n"), await read("scripts/level1/worker.js")]);
  await checkBytes(bytes, wasm);
  await checkBytes(bridge, worker);
  assert.equal(WebAssembly.Module.customSections(new WebAssembly.Module(bytes), "fipsrelocinfo").length, 1);
  if (verify ? profile === "restricted" : profile === "verify") continue;
  assets.set(wasm.path, bytes);
  assets.set(worker.path, bridge);
}
const dir = join(root, "public/assets");
await mkdir(dir, { recursive: true });
for (const name of await readdir(dir)) {
  if (/^qred-go-[0-9a-f]{64}\.(wasm|js)$/.test(name) &&
      !assets.has("/assets/" + name)) await unlink(join(dir, name));
}
for (const [path, bytes] of assets) await writeFile(join(root, "public", path), bytes);
await writeFile(join(root, "public/GO-NOTICES.txt"), notice);

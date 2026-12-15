import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { assets, checkBytes } from "../src/restricted/assets.js";
import pins from "../src/restricted/pins.json" with { type: "json" };

const root = resolve(import.meta.dirname, "..");
const read = name => readFile(join(root, name));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const runtime = await read("vendor/go/wasm_exec.js");
const notice = await read("vendor/go/NOTICE.txt");
assert.equal(digest(runtime), pins.runtime);
assert.equal(digest(notice), pins.notice);
for (const [name, hash] of Object.entries(pins.caller)) {
  assert.equal(digest(await read("scripts/level1/" + name)), hash, "Review the Go caller and rebuild the module");
}
const bytes = {
  wasm: gunzipSync(await read("vendor/go/qred.wasm.gz"), { maxOutputLength: pins.wasm.bytes }),
  worker: Buffer.concat([runtime, Buffer.from("\n"), await read("scripts/level1/worker.js")]),
};
for (const pin of assets) await checkBytes(bytes[pin.kind], pin);
assert.equal(WebAssembly.Module.customSections(new WebAssembly.Module(bytes.wasm), "fipsrelocinfo").length, 1);

const dir = join(root, "public/assets");
await mkdir(dir, { recursive: true });
for (const name of await readdir(dir)) {
  if (/^qred-go-[0-9a-f]{64}\.(wasm|js)$/.test(name) &&
      !assets.some(pin => pin.path === "/assets/" + name)) await unlink(join(dir, name));
}
for (const pin of assets) await writeFile(join(root, "public", pin.path), bytes[pin.kind]);
await writeFile(join(root, "public/GO-NOTICES.txt"), notice);

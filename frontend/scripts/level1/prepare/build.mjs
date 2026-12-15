import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";

const dir = import.meta.dirname;
const out = resolve(dir, "../../../../test-artifacts/level1-prepare");
const built = await build({
  root: resolve(dir, "../../.."), configFile: false, publicDir: false, logLevel: "warn",
  build: { write: false, target: "es2022", minify: true,
    lib: { entry: join(dir, "app.js"), formats: ["iife"], name: "PrepareRelease" } },
});
const output = [built].flat().flatMap(item => item.output);
assert.equal(output.length, 1);
const allowed = ["app.js", "../managed/template.js", "../managed/policy.js"].map(path => resolve(dir, path));
for (const id of Object.keys(output[0].modules)) assert(allowed.includes(id), id);
const script = output[0].code.replace(/\r\n?/g, "\n");
assert(!/<\/script|<!--/i.test(script));
const pin = createHash("sha256").update(script).digest("base64");
const html = readFileSync(join(dir, "index.html"), "utf8").replace("__PIN__", pin).replace("__CODE__", () => script);
mkdirSync(out, { recursive: true });
const path = join(out, "QRed-Prepare.html");
writeFileSync(path, html);
console.log(createHash("sha256").update(html).digest("hex"), path);

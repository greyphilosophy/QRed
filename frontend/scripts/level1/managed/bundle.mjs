import { build } from "vite";
import { createHash } from "node:crypto";
import { join, resolve, relative } from "node:path";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const dir = import.meta.dirname, root = resolve(dir, "../../..");

export async function bundle(out) {
  const renderer = await build({
    root, configFile: false, publicDir: false, logLevel: "warn",
    define: { "import.meta.url": "self.location.href" },
    build: { write: false, target: "es2022", minify: true,
      lib: { entry: join(root, "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
        formats: ["iife"], name: "QRedRenderer" } },
  });
  const worker = [renderer].flat().flatMap(result => result.output);
  assert.equal(worker.length, 1);
  const alias = [
    { find: "#qred-verification", replacement: join(dir, "public.js") },
    { find: /^(?:\.\.?\/)+(?:localCrypto|signingKeys|mlDsa)\.js$/, replacement: join(dir, "public.js") },
    { find: "../pdf/loadPdfTools.js", replacement: join(dir, "pdf.js") },
  ];
  const built = await build({
    root, configFile: false, publicDir: false, logLevel: "warn", resolve: { alias },
    define: { "import.meta.url": "document.baseURI" },
    plugins: [{
      name: "offline-pdf-worker",
      resolveId(id) { if (id === "qred:renderer") return "\0qred:renderer"; },
      load(id) { if (id === "\0qred:renderer") return "export default " + JSON.stringify(worker[0].code); },
    }, {
      name: "public-only-grouping", enforce: "pre",
      resolveId(id) { if (id === "@noble/hashes/sha2.js") return "\0disabled-hash"; },
      load(id) { if (id === "\0disabled-hash") return "export function sha256(){throw new Error('Unsupported record')}"; },
    }],
    build: { write: false, target: "es2022", minify: true,
      lib: { entry: join(dir, "file.js"), formats: ["iife"], name: "QRedFile" } },
  });
  const output = [built].flat().flatMap(result => result.output);
  assert.equal(output.length, 1);
  const inputs = Object.keys(output[0].modules).map(id => id.startsWith("\0") ? id.slice(1) :
    relative(root, id).replaceAll("\\", "/")).sort();
  for (const name of ["src/verifier/pdfFileCheck.js", "src/verifier/scanPdf.js", "src/qredVerifier.js",
    "src/pdf/finalPdfReceipt.js", "scripts/level1/managed/public.js"]) assert(inputs.includes(name), name);
  for (const name of inputs) {
    assert(!/\/(?:signingKeys|mlDsa|localCrypto|qredSealer)\.js$|@noble\/|\/worker\/index\.js/.test(name), name);
  }
  const code = output[0].code.replace(/\r\n?/g, "\n");
  const bytes = Buffer.from(code);
  assert(bytes.length < 16 * 1024 * 1024);
  writeFileSync(join(out, "QRed-PDF.qred"), bytes);
  return { inputs, size: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") };
}

#!/usr/bin/env node
// A separate local-only bundle. This entry is never part of QRed's deployment.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = resolve(frontend, "build-smoke");
const entry = resolve(frontend, "scripts/verificationImprovements/browserSmoke.html");
const originalHtml = await readFile(join(frontend, "index.html"), "utf8");
const originalStyles = [...originalHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join("\n");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: frontend, encoding: "utf8" }).trim();
const hash = value => createHash("sha256").update(value).digest("hex");
const sources = {};
async function fingerprint(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await fingerprint(path);
    else if (/\.(?:[cm]?js|jsx|css|html|json)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      sources[relative(frontend, path)] = hash(await readFile(path));
    }
  }
}
await fingerprint(join(frontend, "src"));
await fingerprint(join(frontend, "scripts/verificationImprovements"));
sources["public/sw.js"] = hash(await readFile(join(frontend, "public/sw.js")));
sources["index.html"] = hash(originalHtml);
await build({
  configFile: false,
  root: frontend,
  publicDir: join(frontend, "public"),
  plugins: [react(), { name: "smoke-original-page-styles", transformIndexHtml: () => [
    { tag: "style", children: originalStyles, injectTo: "head" },
  ] }],
  define: {
    "import.meta.env.QRED_BUILD_ID": JSON.stringify(revision),
    "import.meta.env.VITE_ENABLE_INK_DISCOVERY": JSON.stringify("true"),
  },
  build: { outDir, emptyOutDir: true, rollupOptions: { input: entry } },
});
const assets = [];
for (const name of await readdir(join(outDir, "assets"))) {
  const bytes = await readFile(join(outDir, "assets", name));
  assets.push({ name, bytes: bytes.length, sha256: hash(bytes) });
}
await writeFile(join(outDir, "smoke-build.json"), JSON.stringify({
  version: 1, revision, generatedAt: new Date().toISOString(),
  sourceFingerprint: hash(JSON.stringify(sources)), sourceFiles: sources, assets,
  scope: "Separate local validation bundle; feature enabled here only; default production build unchanged.",
}, null, 2) + "\n");
console.log(JSON.stringify({ outDir, entryPath: "/scripts/verificationImprovements/browserSmoke.html", assets }, null, 2));

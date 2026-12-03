import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const source = dirname(require.resolve("pdfjs-dist/package.json"));
const { version } = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
const target = fileURLToPath(new URL(`../public/pdfjs/${version}/`, import.meta.url));
await mkdir(target, { recursive: true });
const files = [];
for (const folder of ["cmaps", "standard_fonts", "wasm"]) {
  await cp(join(source, folder), join(target, folder), { recursive: true });
  for (const name of (await readdir(join(source, folder))).sort()) {
    if (!/\.(?:bcmap|pfb|ttf|wasm|js)$/.test(name)) continue;
    const bytes = await readFile(join(source, folder, name));
    files.push({ path: `${folder}/${name}`, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
}
await cp(join(source, "LICENSE"), join(target, "LICENSE"));
await writeFile(join(target, "offline.json"), JSON.stringify({ version, files }));

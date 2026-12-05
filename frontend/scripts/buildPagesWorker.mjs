import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

await build({ entryPoints: ["worker/index.js"], bundle: true, format: "esm", platform: "browser",
  target: "es2022", outfile: "build/_worker.js", minify: true });

// Public build revision helps distinguish deployed code from stale caches.
let commit = process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA;
if (!commit) {
  try { commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); }
  catch { commit = "unknown"; }
}
writeFileSync("build/build-info.json", JSON.stringify({ commit }) + "\n");

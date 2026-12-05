import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

// Publish only the revision, never the rest of the build environment.
const isSha = value => /^[0-9a-f]{40}$/.test(value ?? "");
let commit = [process.env.WORKERS_CI_COMMIT_SHA, process.env.CF_PAGES_COMMIT_SHA,
  process.env.GITHUB_SHA].find(isSha);
if (!commit) {
  try { commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { /* A local source archive may not contain Git metadata. */ }
}
writeFileSync("build/build-info.json", JSON.stringify({ commit: isSha(commit) ? commit : "unknown" }) + "\n");

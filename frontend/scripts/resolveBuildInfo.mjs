import { execFileSync } from "node:child_process";

const isSha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const git = args => execFileSync("git", args, {
  encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
}).trim();

// Use the same validated revision for the client bundle and public build-info.json.
// The revision date comes from Git, not the current clock, for reproducible builds.
export function resolveBuildInfo(env = process.env, runGit = git) {
  let commit = [env.WORKERS_CI_COMMIT_SHA, env.CF_PAGES_COMMIT_SHA, env.GITHUB_SHA].find(isSha);
  if (!commit) {
    try { commit = runGit(["rev-parse", "HEAD"]); }
    catch { /* A source archive may not include Git metadata. */ }
  }
  if (!isSha(commit)) return { commit: null, revisionDate: null };

  let revisionDate = null;
  try {
    const date = new Date(runGit(["show", "-s", "--format=%cI", commit]));
    if (Number.isFinite(date.getTime())) revisionDate = date.toISOString().slice(0, 10);
  } catch { /* The deployment SHA may be absent from a shallow checkout. */ }
  return { commit, revisionDate };
}

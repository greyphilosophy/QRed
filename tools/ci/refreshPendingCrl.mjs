import { execFileSync } from "node:child_process";
import { refreshPending } from "../../frontend/scripts/updateCrl.mjs";
import { parseJson } from "../../frontend/src/parseJson.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bot = "github-actions[bot]";
const repo = process.env.GITHUB_REPOSITORY;
const number = process.argv[2];
const dir = "frontend/src/registry/crl/";
const paths = [dir + "lists.json", dir + "release.json"];
const env = { ...process.env };
const git = (...args) => execFileSync("git", args, { encoding: "utf8", env }).trim();
const api = suffix => JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/pulls/" + number + suffix]));
function requireReview(ok, reason) {
  if (!ok) throw Error("CRL review needs manual inspection: " + reason);
}

function openHead() {
  const pr = api("");
  requireReview(pr.state === "open" && !pr.draft && pr.user.login === bot && pr.base.ref === "main" &&
    pr.head.repo?.full_name === repo && /^automation\/registry-crl-[0-9a-f]{20}$/.test(pr.head.ref) &&
    /^[a-f0-9]{40}$/.test(pr.head.sha), "unexpected pull request");
  return pr;
}

requireReview(/^\d+$/.test(number), "invalid number");
const pr = openHead();
const { sha, ref } = pr.head;
const commits = api("/commits?per_page=100");
requireReview(commits.length > 0 && commits.length === pr.commits && commits.at(-1).sha === sha &&
  commits.every(c => c.author?.login === bot && c.committer?.login === bot && c.parents.length === 1),
  "manual edits or unexpected history");

const branch = "refs/heads/" + ref;
git("fetch", "--no-tags", "--depth=" + (commits.length + 1), "origin", branch);
requireReview(git("rev-parse", "FETCH_HEAD") === sha, "head moved");
const base = sha + "~" + commits.length;
requireReview(git("diff", "--name-only", "--no-renames", base, sha) === paths.join("\n") &&
  git("ls-tree", sha, "--", ...paths).split("\n").every(line => line.startsWith("100644 blob ")),
  "unexpected files or modes");

// Read only the two data blobs. All code, dependency versions and trust pins come from main.
function snapshot(ref) {
  const blob = path => execFileSync("git", ["cat-file", "blob", ref + ":" + path], { maxBuffer: 2 * 1024 * 1024 });
  return { bytes: blob(paths[0]), release: parseJson(blob(paths[1])) };
}
const next = await refreshPending(snapshot(sha), snapshot(""), new Date(), snapshot("HEAD"));
function buildCommit() {
  git("read-tree", sha);
  const contents = [next.bytes, JSON.stringify(next.release, null, 2) + "\n"];
  for (const [i, path] of paths.entries()) {
    const id = execFileSync("git", ["hash-object", "-w", "--stdin"], { input: contents[i], encoding: "utf8" }).trim();
    git("update-index", "--cacheinfo", "100644", id, path);
  }
  return git("-c", "user.name=" + bot, "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
    "commit-tree", git("write-tree"), "-p", sha, "-m", "Refresh verified signer revocations " + next.release.sha256.slice(0, 12));
}

if (!next) {
  console.log("No signed list advanced beyond PR #" + number + ".");
} else {
  const temp = mkdtempSync(join(tmpdir(), "qred-crl-"));
  env.GIT_INDEX_FILE = join(temp, "index");
  let commit;
  try { commit = buildCommit(); }
  finally { rmSync(temp, { recursive: true, force: true }); }
  delete env.GIT_INDEX_FILE;
  const latest = openHead();
  requireReview(latest.head.sha === sha && latest.head.ref === ref, "review changed");
  git("push", "--force-with-lease=" + branch + ":" + sha, "origin", commit + ":" + branch);
  console.log("Refreshed PR #" + number + " at " + commit + ". Review the new data and CI results.");
}

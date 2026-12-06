// Optional, Node-only reporting for fictional optical regressions.
// Correctness assertions belong in the regression tests, not in this helper.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function createBenchmarkOutput({ file, directory } = {}) {
  if (file && directory) throw Error("Choose a benchmark file or directory, not both");
  const target = file || (directory && join(directory, "results.json"));
  const enabled = Boolean(target);
  return {
    enabled,
    start() { return enabled ? performance.now() : null; },
    elapsed(started) { return started === null ? null : Math.round(performance.now() - started); },
    revision({ trackChanges = false } = {}) {
      if (!enabled) return {};
      const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      if (!trackChanges) return { revision };
      return { revision, trackedChanges: Boolean(execFileSync("git",
        ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim()) };
    },
    log(label, record) {
      if (enabled) console.log(label, JSON.stringify(record));
    },
    write(report) {
      if (!enabled) return;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, JSON.stringify(report, null, 2) + "\n");
    },
    exportPdf(name, bytes) {
      if (!directory) return;
      if (!/^[A-Za-z0-9_-]+\.pdf$/.test(name)) throw Error("Invalid benchmark PDF filename");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, name), bytes);
    },
  };
}

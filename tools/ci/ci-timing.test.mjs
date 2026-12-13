import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { history, report } from "./ci-timing.mjs";

const at = seconds => new Date(seconds * 1000).toISOString();
const run = (id, extra) => ({
  id, run_number: id, workflow_id: 42, run_attempt: 1, event: "pull_request",
  conclusion: "success", created_at: at(0), updated_at: at(400), ...extra,
});
const job = (name, duration, delay = 0) => ({
  name, conclusion: "success", started_at: at(delay), completed_at: at(delay + duration),
});

function api(previous, jobsFor) {
  return async path => {
    if (path === "workflows/42/runs?event=pull_request&status=success&per_page=20") {
      return { workflow_runs: previous };
    }
    const [, id] = path.match(/^runs\/(\d+)\/attempts\/1\/jobs\?per_page=100$/);
    const jobs = jobsFor(Number(id));
    return { jobs, total_count: jobs.length };
  };
}

test("use earlier successful first attempts from the same workflow, event and browser layout", async () => {
  const previous = [
    run(11), run(10), run(9, { event: "push" }), run(8, { run_attempt: 2 }),
    run(7, { conclusion: "cancelled" }), run(6, { workflow_id: 41 }), run(5), run(4), run(3),
  ];
  const runs = await history(run(10), api(previous, id => {
    assert.ok([10, 5, 4, 3].includes(id));
    return [job("E2E (a)", id * 10), job(id === 5 ? "E2E (old)" : "E2E (b)", 60)];
  }));
  assert.deepEqual(runs.map(item => item.id), [10, 4, 3]);
  assert.equal(runs[0].browserMedian, 80);
  assert.match(report(runs, "example/repo").summary, /E2E \(a\) \| 0s \| 100s \| 35s/);
});

test("waiting for a runner or an upstream job must not make a fast shard look expensive", async () => {
  const runs = await history(run(1), api([], () => [
    job("E2E (a)", 60, 300), job("E2E (b)", 60), job("E2E (c)", 60),
    job("Lint", 400), { name: "Optional", conclusion: "skipped" },
    { ...job("untrusted\n::error::text", 10), id: 20, logs_url: "private" },
  ]));
  assert.equal(runs[0].elapsed, 400);
  assert.equal(runs[0].jobs.length, 5);
  assert.doesNotMatch(JSON.stringify(runs), /untrusted|error|private|Optional/);
  const { summary, warnings } = report(runs, "example/repo");
  assert.match(summary, /E2E \(a\) \| 300s \| 60s/);
  assert.deepEqual(warnings, []);
});

test("a browser shard must cross both the 30s and 50% thresholds for an advisory", async () => {
  for (const [typical, slow, count] of [[20, 49, 0], [100, 149, 0], [60, 90, 1], [135, 225, 1]]) {
    const runs = await history(run(1), api([], () => [
      job("E2E (a)", typical), job("E2E (b)", typical), job("E2E (c)", slow),
    ]));
    const { summary, warnings } = report(runs, "example/repo");
    assert.equal(warnings.length, count);
    if (count) assert.ok(summary.includes(warnings[0]) && warnings[0].includes("E2E (c)"));
  }
});

test("a partial job page cannot silently hide the slowest shard", async () => {
  await assert.rejects(history(run(1), async () => ({
    workflow_runs: [], jobs: [job("E2E (a)", 100)], total_count: 32,
  })), /Incomplete CI job list/);
});

test("the follow-up report runs trusted default-branch code with read-only access", () => {
  const yaml = readFileSync(new URL("../../.github/workflows/ci-timing.yml", import.meta.url), "utf8");
  assert.match(yaml, /workflow_run:\s+workflows: \[CI\]\s+types: \[completed\]/);
  assert.match(yaml, /permissions:\s+actions: read\s+contents: read\s+jobs:/);
  assert.match(yaml, /ref: \$\{\{ github\.sha \}\}\s+persist-credentials: false/);
  assert.doesNotMatch(yaml, /head_sha|head_branch|download-artifact|actions\/cache|: write/);
  assert.match(yaml, /run: node tools\/ci\/ci-timing\.mjs/);
  assert.match(yaml, /path: ci-timing\.json/);
});

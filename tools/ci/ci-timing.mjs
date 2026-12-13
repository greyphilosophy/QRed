import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function seconds(from, to) {
  const delta = (Date.parse(to) - Date.parse(from)) / 1000;
  if (!Number.isFinite(delta) || delta < 0) throw new Error("Invalid CI timestamps");
  return delta;
}

const browser = job => /^E2E \([a-z0-9-]+\)$/.test(job.name);

async function measure(run, get) {
  const { jobs, total_count } = await get(`runs/${run.id}/attempts/1/jobs?per_page=100`);
  if (jobs.length !== total_count) throw new Error("Incomplete CI job list");
  const completed = jobs.filter(job => job.conclusion === "success").map(job => ({
    name: /^[A-Za-z0-9 ()/,-]{1,120}$/.test(job.name) ? job.name : `Job ${job.id}`,
    delay: seconds(run.created_at, job.started_at),
    duration: seconds(job.started_at, job.completed_at),
  }));
  const shards = completed.filter(browser);
  if (!shards.length) throw new Error("No browser jobs found");
  return {
    id: run.id, number: run.run_number, event: run.event,
    elapsed: seconds(run.created_at, run.updated_at),
    browserMedian: median(shards.map(job => job.duration)),
    jobs: completed,
  };
}

export async function history(run, get) {
  const eligible = item => item.conclusion === "success" && item.run_attempt === 1 &&
    item.workflow_id === run.workflow_id && item.event === run.event;
  if (!eligible(run) || !["pull_request", "push"].includes(run.event)) throw new Error("Unsupported CI run");
  const { workflow_runs } = await get(`workflows/${run.workflow_id}/runs?event=${run.event}&status=success&per_page=20`);
  const previous = workflow_runs.filter(item => eligible(item) && item.run_number < run.run_number)
    .sort((a, b) => b.run_number - a.run_number).slice(0, 4);
  const current = await measure(run, get);
  const layout = item => item.jobs.filter(browser).map(job => job.name).sort().join(",");
  const runs = [current];
  for (const item of previous) {
    const prior = await measure(item, get);
    if (layout(prior) === layout(current)) runs.push(prior);
  }
  return runs;
}

export function report([current, ...previous], repository) {
  const warnings = [];
  const lines = [
    `## [CI #${current.number}](https://github.com/${repository}/actions/runs/${current.id}) · ${current.event}`,
    `Elapsed **${current.elapsed}s**. Browser median **${current.browserMedian}s**. Comparable prior runs: ${previous.length}.`,
    "",
    "Start delay includes dependencies and queue time. Duration includes setup. Prior values are medians.",
    "",
    "| Job | Start delay | Duration | Prior |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const job of current.jobs.toSorted((a, b) => b.duration - a.duration)) {
    const prior = previous.map(run => run.jobs.find(other => other.name === job.name)?.duration)
      .filter(value => value !== undefined);
    lines.push(`| ${job.name} | ${job.delay}s | ${job.duration}s | ${prior.length ? median(prior) + "s" : "—"} |`);
    if (browser(job) && job.duration >= 1.5 * current.browserMedian && job.duration - current.browserMedian >= 30) {
      warnings.push(`${job.name} took ${job.duration}s against a browser median of ${current.browserMedian}s.`);
    }
  }
  return { summary: [...lines, "", ...warnings].join("\n") + "\n", warnings };
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY: repository, GH_TOKEN, GITHUB_EVENT_PATH, GITHUB_STEP_SUMMARY } = process.env;
  const { workflow_run } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  const runs = await history(workflow_run, async path => {
    const response = await fetch(`https://api.github.com/repos/${repository}/actions/${path}`, {
      headers: { Authorization: `Bearer ${GH_TOKEN}` },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`GitHub Actions returned HTTP ${response.status}`);
    return response.json();
  });
  const { summary, warnings } = report(runs, repository);
  writeFileSync("ci-timing.json", JSON.stringify(runs, null, 2) + "\n");
  appendFileSync(GITHUB_STEP_SUMMARY, summary);
  for (const warning of warnings) console.log(`::warning title=Browser shard imbalance::${warning}`);
}

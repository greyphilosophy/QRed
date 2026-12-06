#!/usr/bin/env node
// Lockfile-only registry audit. No install scripts, source files or document data
// are transmitted. Findings and an unavailable/invalid audit are distinct outcomes.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scopes = {
  root: { cwd: root, args: [] },
  production: { cwd: resolve(root, "frontend"), args: ["--omit=dev"] },
  frontend: { cwd: resolve(root, "frontend"), args: [] },
};
const severities = ["info", "low", "moderate", "high", "critical"];
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function validateAuditReport(report, status) {
  const counts = report?.metadata?.vulnerabilities;
  if (!isRecord(report) || report.auditReportVersion !== 2 || report.error ||
      !isRecord(report.vulnerabilities) || !isRecord(counts) ||
      ![...severities, "total"].every(k => Number.isSafeInteger(counts[k]) && counts[k] >= 0) ||
      ![0, 1].includes(status) || (status !== 0 && counts.total === 0)) {
    throw Error("npm audit did not return a complete advisory report");
  }
  // npm audit v2 counts affected package records by their highest severity.
  // A zero or understated summary must not conceal actual findings.
  const actual = Object.fromEntries(severities.map(severity => [severity, 0]));
  const records = Object.values(report.vulnerabilities);
  for (const record of records) {
    if (!isRecord(record) || typeof record.severity !== "string" ||
        !Object.hasOwn(actual, record.severity)) {
      throw Error("npm audit returned an invalid advisory severity");
    }
    actual[record.severity]++;
  }
  if (counts.total !== records.length || severities.some(k => counts[k] !== actual[k])) {
    throw Error("npm audit returned inconsistent advisory counts");
  }
  return counts;
}

function runAudit() {
  const [scope, output, ...flags] = process.argv.slice(2);
  if (!Object.hasOwn(scopes, scope) || !output || flags.some(x => x !== "--report-only")) {
    throw Error("Usage: node tools/ci/npm-audit-report.mjs root|production|frontend output.json [--report-only]");
  }
  const { cwd, args } = scopes[scope];
  const result = spawnSync("npm", ["audit", "--package-lock-only", "--ignore-scripts",
    "--audit-level=high", "--json", ...args], { cwd, encoding: "utf8", timeout: 180000,
    maxBuffer: 16 * 1024 * 1024 });
  if (result.error || ![0, 1].includes(result.status)) throw Error("npm audit could not complete");
  let report;
  try { report = JSON.parse(result.stdout); }
  catch { throw Error("npm audit did not return valid JSON"); }
  const counts = validateAuditReport(report, result.status);
  const destination = resolve(output);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ scope, counts }));
  for (const [name, v] of Object.entries(report.vulnerabilities)) {
    console.log(JSON.stringify({ package: name, severity: v.severity,
      direct: v.isDirect, range: v.range, nodes: v.nodes,
      advisories: v.via?.map(a => typeof a === "string" ? a : {
        title: a.title, url: a.url, severity: a.severity, range: a.range }),
      fixAvailable: v.fixAvailable }));
  }
  const serious = counts.high + counts.critical;
  if (serious) {
    console.error(scope + ": " + serious + " high/critical findings; remediation remains outstanding.");
    if (!flags.includes("--report-only")) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runAudit();
}

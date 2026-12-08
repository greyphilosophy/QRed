import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { resolveBuildInfo } from "../scripts/resolveBuildInfo.mjs";

const testHtmlPath = resolve(process.cwd(), "test.html");

describe("frontend/test.html diagnostic footer", () => {
  it("uses the package version and optional build revision, not a stale hardcoded label", () => {
    const html = readFileSync(testHtmlPath, "utf8");
    expect(html).toContain('id="appVersion">Build information loading</span>');
    expect(html).toContain('import { version as appVersion } from "./package.json";');
    expect(html).toContain("import.meta.env.QRED_BUILD_ID");
    expect(html).not.toContain("v1.0.11");
    expect(html).toContain(".app-version {");
    expect(html).toContain('aria-hidden="true">📷</div>');
  });
});

describe("shared build revision metadata", () => {
  const workers = "a".repeat(40), pages = "b".repeat(40), actions = "c".repeat(40), local = "d".repeat(40);

  // The revision date comes from Git, not the current clock, for reproducible builds.
  it("prefers the valid Workers revision, then Pages, then GitHub", () => {
    const calls = [];
    const git = args => { calls.push(args); return "2026-12-06T18:30:00-08:00"; };
    const env = { WORKERS_CI_COMMIT_SHA: workers, CF_PAGES_COMMIT_SHA: pages, GITHUB_SHA: actions };
    expect(resolveBuildInfo(env, git)).toEqual({ commit: workers, revisionDate: "2026-12-07" });
    expect(calls).toEqual([["show", "-s", "--format=%cI", workers]]);
    expect(resolveBuildInfo({ ...env, WORKERS_CI_COMMIT_SHA: "invalid" }, git).commit).toBe(pages);
    expect(resolveBuildInfo({ GITHUB_SHA: actions }, git).commit).toBe(actions);
  });

  it("falls back to local Git and does not fabricate unavailable metadata", () => {
    const git = args => args[0] === "rev-parse" ? local : "2026-12-07T00:00:00Z";
    expect(resolveBuildInfo({}, git)).toEqual({ commit: local, revisionDate: "2026-12-07" });
    const unavailable = () => { throw new Error("no Git metadata"); };
    expect(resolveBuildInfo({}, unavailable)).toEqual({ commit: null, revisionDate: null });
    expect(resolveBuildInfo({ WORKERS_CI_COMMIT_SHA: workers }, unavailable))
      .toEqual({ commit: workers, revisionDate: null });
  });
});

// Publish only the revision, never the rest of the build environment.
it.each([
  ["valid Workers revision", "e".repeat(40), "e".repeat(40)],
  ["invalid revision without Git", "not-a-sha", "unknown"],
])("writes only the public commit to build-info.json (%s)", (_name, revision, expected) => {
  const dir = mkdtempSync(resolve(tmpdir(), "qred-build-info-"));
  const script = resolve(process.cwd(), "scripts", "writeBuildInfo.mjs");
  try {
    mkdirSync(resolve(dir, "build"));
    execFileSync(process.execPath, [script], {
      cwd: dir,
      env: { PATH: "", WORKERS_CI_COMMIT_SHA: revision,
        QRED_ATTESTATION_PRIVATE_KEY: "fictional-private-seed",
        QRED_GOOGLE_CLIENT_SECRET: "fictional-client-secret" },
    });
    const raw = readFileSync(resolve(dir, "build", "build-info.json"), "utf8");
    expect(raw).toBe(JSON.stringify({ commit: expected }) + "\n");
    expect(JSON.parse(raw)).toEqual({ commit: expected });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

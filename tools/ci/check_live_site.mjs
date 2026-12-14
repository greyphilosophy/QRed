// Probe actual Cloudflare routing; Vite preview alone cannot detect edge redirects.
// Usage: node tools/ci/check_live_site.mjs [--site https://qred.org] [--expected-sha COMMIT] [--check-notices]
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { publicRegistryPaths } from "../../frontend/scripts/publicRegistries.mjs";

const redirects = new Set([301, 302, 303, 307, 308]);
const sitePages = [
  ["/", "QRed — Check or Seal Documents"],
  ["/app/", "QRed — Check or Seal Documents"],
  ["/verify.htm", "QRed — Scan and Check a Document"],
  ["/security", "Security & Architecture"],
  ["/security.html", "Security & Architecture"],
  ["/security/", "Security & Architecture"],
  ["/privacy.html", "| QRed"],
  ["/terms.html", "| QRed"],
  ["/data-deletion.html", "| QRed"],
  ["/test.html", "QR Photo Analyzer"],
];
// Use the same reviewed hashes enforced by the production build. Include the
// English package metadata as attribution evidence, not the binary model.
export async function reviewedNoticeExpectations() {
  const reviewed = JSON.parse(await readFile(new URL("../../frontend/scripts/reviewedComponentNotices.json", import.meta.url), "utf8"));
  const rows = [["THIRD-PARTY-NOTICES.txt", reviewed.consolidatedSha256]];
  for (const component of reviewed.packages) {
    for (const [, destination, sha256] of component.files) {
      if (/^(?:LICENSE|NOTICE)(?:$|[-_.])/.test(destination.split("/").at(-1))
          || destination === "ocr/v1/worker.min.js.LICENSE.txt"
          || destination === "ocr/v1/english-package.json") rows.push([destination, sha256]);
    }
  }
  rows.push(...reviewed.generated);
  for (const path of publicRegistryPaths) {
    const bytes = await readFile(new URL("../../frontend/src/" + path, import.meta.url));
    rows.push([path, createHash("sha256").update(bytes).digest("hex")]);
  }
  return rows;
}

function validateNoticeExpectations(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error("Missing reviewed notice expectations");
  const paths = new Set();
  for (const [path, sha256] of rows) {
    if (typeof path !== "string" || (!publicRegistryPaths.includes(path) && !/^(?:(?:THIRD-PARTY-NOTICES|OCR-WORKER-THIRD-PARTY-NOTICES)\.txt|(?:ocr|pdfjs)\/[a-zA-Z0-9_.\/-]+)$/.test(path))
        || path.split("/").some(part => !part || part === "." || part === "..")
        || !/^[0-9a-f]{64}$/.test(sha256 ?? "") || paths.has(path)) {
      throw Error("Invalid reviewed notice expectation");
    }
    paths.add(path);
  }
  if (!paths.has("THIRD-PARTY-NOTICES.txt")) throw Error("Missing consolidated notice expectation");
}

export async function inspectSite({ origin = "https://qred.org", fetcher = fetch, expectedSha,
  checkNotices = false, noticeExpectations, signal } = {}) {
  const notices = checkNotices ? (noticeExpectations ?? await reviewedNoticeExpectations()) : [];
  if (checkNotices) validateNoticeExpectations(notices);
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.pathname !== "/") throw Error("Expected an HTTPS origin");
  const passed = [], failures = [];
  // Leave time for diagnostics before the five-minute workflow deadline.
  const deadline = AbortSignal.timeout(120_000);
  const probeSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
  let initialCommit;
  function checkBudget() {
    if (probeSignal.aborted) throw Error("Overall probe deadline exceeded or cancelled");
  }
  async function follow(path, raw = false) {
    let url = new URL(path, base);
    const chain = [], seen = new Set();
    for (let i = 0; i < 7; i++) {
      if (url.protocol !== "https:") throw Error("HTTP downgrade at " + url.href);
      if (url.origin !== base.origin) throw Error("Cross-origin redirect to " + url.href);
      if (seen.has(url.href)) throw Error("Redirect loop");
      seen.add(url.href);
      checkBudget();
      const response = await fetcher(url.href, {
        redirect: "manual", cache: "no-store",
        signal: AbortSignal.any([probeSignal, AbortSignal.timeout(15000)]),
      });
      chain.push({ url: url.pathname, status: response.status });
      if (redirects.has(response.status)) {
        const location = response.headers.get("location");
        if (!location) throw Error("Redirect missing Location");
        url = new URL(location, url);
        continue;
      }
      const body = raw ? Buffer.from(await response.arrayBuffer()) : await response.text();
      checkBudget();
      return { status: response.status, headers: response.headers, body, chain };
    }
    throw Error("Excessive redirects");
  }
  async function check(path, verify, raw = false) {
    try {
      const result = await follow(path, raw);
      verify(result);
      passed.push({ path, finalStatus: result.status, chain: result.chain });
    } catch (error) {
      failures.push(path + ": " + (error?.message || String(error)));
    }
  }
  function status(result, expected) {
    if (result.status !== expected) throw Error("expected HTTP " + expected + ", got " + result.status);
  }
  for (const [path, title] of sitePages) {
    await check(path, r => {
      status(r, 200);
      if (path === "/app/" && r.chain.length !== 1) throw Error("Installed app launch redirected");
      if (path.startsWith("/security") && r.chain.at(-1).url !== "/security") {
        throw Error("Unexpected security page destination");
      }
      if (!r.body.includes(title)) throw Error("Page title missing (stale deployment?)");
      if (!r.headers.get("content-type")?.includes("text/html")) throw Error("Expected HTML");
      for (const [header, value] of [
        ["x-content-type-options", "nosniff"],
        ["x-frame-options", "deny"],
        ["referrer-policy", "no-referrer"],
      ]) {
        if (r.headers.get(header)?.toLowerCase() !== value) throw Error("Missing " + header);
      }
      if (["/", "/app/", "/verify.htm"].includes(path) && (
        !r.body.includes('name="description"') || !r.body.includes("<noscript>")
      )) throw Error("Missing metadata or JavaScript-disabled guidance");
      if (path === "/test.html" && (!r.body.includes("noindex") || r.body.includes("v1.0.11"))) {
        throw Error("Public diagnostic metadata is stale");
      }
    });
  }
  await check("/manifest.json", r => {
    status(r, 200);
    const manifest = JSON.parse(r.body);
    if (manifest.id !== "/" || manifest.start_url !== "/app/" || manifest.scope !== "/app/") {
      throw Error("Unexpected installed app identity, start URL or scope");
    }
    if (manifest.orientation) throw Error("PWA is orientation locked");
    if (!manifest.icons?.some(icon => icon.purpose === "maskable")) throw Error("No maskable icon");
  });
  function verifyBuildInfo(r) {
    status(r, 200);
    if (!r.headers.get("content-type")?.includes("application/json")) throw Error("Expected JSON");
    if (!r.headers.get("cache-control")?.split(",").some(value => value.trim().toLowerCase() === "no-store")) {
      throw Error("Build metadata must not be cached");
    }
    const { commit } = JSON.parse(r.body);
    if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) throw Error("Missing build commit SHA");
    if (expectedSha && expectedSha !== commit) throw Error("Deployed commit differs from expected SHA");
    return commit;
  }
  await check("/build-info.json", r => {
    initialCommit = verifyBuildInfo(r);
    passed.push({ buildCommit: initialCommit });
  });
  await check("/qred-unknown-404-smoke-20261204", r => {
    status(r, 404);
    if (!r.body.includes("Page not found")) throw Error("Missing 404 page");
  });
  for (const [path, expectedHash] of notices) {
    await check("/" + path, r => {
      status(r, 200);
      if (r.chain.at(-1).url !== "/" + path) throw Error("Unexpected notice destination");
      const actualHash = createHash("sha256").update(r.body).digest("hex");
      if (actualHash !== expectedHash) throw Error("Deployed notice bytes differ from reviewed SHA-256");
    }, true);
  }
  if (checkNotices) {
    await check("/build-info.json", r => {
      const commit = verifyBuildInfo(r);
      if (!initialCommit || commit !== initialCommit) {
        throw Error("Deployment revision changed or was unverified during notice probe; result inconclusive");
      }
      passed.push({ buildCommitAfterNotices: commit });
    });
  }
  return { passed, failures, ok: !failures.length };
}
export function parseSmokeArgs(args) {
  const { values } = parseArgs({ args, options: {
    site: { type: "string" }, "expected-sha": { type: "string" }, "check-notices": { type: "boolean" },
  } });
  if (values.site !== undefined && !values.site.trim()) throw Error("Expected a non-empty --site");
  const expectedSha = values["expected-sha"];
  if (expectedSha !== undefined && !/^[0-9a-f]{40}$/.test(expectedSha)) {
    throw Error("Expected a full 40-character lowercase commit SHA for --expected-sha");
  }
  return { origin: values.site ?? "https://qred.org", expectedSha,
    ...(values["check-notices"] ? { checkNotices: true } : {}) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await inspectSite(parseSmokeArgs(process.argv.slice(2)));
    for (const entry of report.passed) console.log("PASS", JSON.stringify(entry));
    for (const failure of report.failures) console.error("FAIL", failure);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error("FAIL", error?.message || String(error));
    process.exitCode = 1;
  }
}

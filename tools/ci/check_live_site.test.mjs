import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { inspectSite, parseSmokeArgs, reviewedNoticeExpectations } from "./check_live_site.mjs";

const sha = "a".repeat(40);
const htmlHeaders = { "content-type": "text/html", "x-content-type-options": "nosniff",
  "x-frame-options": "DENY", "referrer-policy": "no-referrer" };
const app = { id: "/", start_url: "/app/", scope: "/app/", icons: [{ purpose: "maskable" }] };
const titles = { "/": "QRed — Check or Seal Documents", "/app/": "QRed — Check or Seal Documents",
  "/verify.htm": "QRed — Scan and Check a Document",
  "/security": "Security & Architecture", "/privacy.html": "Privacy | QRed",
  "/terms.html": "Terms | QRed", "/data-deletion.html": "Data Deletion | QRed",
  "/test.html": "QR Photo Analyzer" };

function mockSite(overrides = {}) {
  return async href => {
    const path = new URL(href).pathname;
    if (overrides[path]) return overrides[path];
    if (path === "/security.html" || path === "/security/") {
      return new Response(null, { status: 307, headers: { location: "/security" } });
    }
    if (path === "/manifest.json") {
      return Response.json(app);
    }
    if (path === "/build-info.json") return Response.json({ commit: sha }, { headers: { "cache-control": "no-store" } });
    if (path === "/qred-unknown-404-smoke-20261204") {
      return new Response("Page not found", { status: 404 });
    }
    return new Response((titles[path] || "unknown") +
      '<meta name="description"><noscript>JavaScript required</noscript><meta name="robots" content="noindex">',
      { headers: htmlHeaders });
  };
}

test("passes healthy edge routes and a matching build revision", async () => {
  const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite(), expectedSha: sha });
  assert.deepEqual(report.failures, []);
  assert.equal(report.ok, true);
  assert.equal(report.passed.find(result => result.path === "/security").chain.length, 1);
  for (const alias of ["/security.html", "/security/"]) {
    assert.deepEqual(report.passed.find(result => result.path === alias).chain, [
      { url: alias, status: 307 }, { url: "/security", status: 200 },
    ]);
  }
});

test("rejects HTTP downgrade at any redirect hop", async () => {
  const downgrade = new Response(null, { status: 302,
    headers: { location: "http://qred.example/security.html" } });
  const report = await inspectSite({ origin: "https://qred.example",
    fetcher: mockSite({ "/security": downgrade }) });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some(error => error.includes("HTTP downgrade")));
});

test("rejects SPA 200 on an unknown path and a missing security header", async () => {
  const errors = {
    "/qred-unknown-404-smoke-20261204": new Response("QRed — Check or Seal Documents"),
    "/": new Response("QRed — Check or Seal Documents", { headers: { "content-type": "text/html" } }),
  };
  const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite(errors) });
  assert.ok(report.failures.some(error => error.includes("expected HTTP 404")));
  assert.ok(report.failures.some(error => error.includes("Missing x-content-type-options")));
});

test("rejects a deployment SHA mismatch", async () => {
  const report = await inspectSite({ origin: "https://qred.example",
    fetcher: mockSite(), expectedSha: "b".repeat(40) });
  assert.ok(report.failures.some(error => error.includes("Deployed commit differs")));
});

test("rejects the deployed security loop from a redirect opposing Cloudflare's", async () => {
  const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite({
    "/security": new Response(null, { status: 301, headers: { location: "/security.html" } }),
  }) });
  assert.ok(report.failures.includes("/security: Redirect loop"));
  assert.ok(report.failures.includes("/security.html: Redirect loop"));
});

test("rejects build metadata missing from the deployed static assets", async () => {
  const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite({
    "/build-info.json": new Response("Page not found", { status: 404 }),
  }) });
  assert.ok(report.failures.includes("/build-info.json: expected HTTP 200, got 404"));
});


test("rejects a cross-origin redirect before fetching the foreign host", async () => {
  const requested = [];
  const mock = mockSite({
    "/security": new Response(null, { status: 302, headers: { location: "https://foreign.example/security" } }),
  });
  const report = await inspectSite({ origin: "https://qred.example", fetcher: async href => {
    requested.push(href);
    return mock(href);
  } });
  assert.equal(report.ok, false);
  assert.ok(report.failures.includes("/security: Cross-origin redirect to https://foreign.example/security"));
  assert.ok(requested.every(href => new URL(href).origin === "https://qred.example"));
});

test("rejects a redirect without a Location header", async () => {
  const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite({
    "/security": new Response(null, { status: 302 }),
  }) });
  assert.equal(report.ok, false);
  assert.ok(report.failures.includes("/security: Redirect missing Location"));
});

test("rejects cacheable deployment metadata even for a matching revision", async () => {
  const report = await inspectSite({ origin: "https://qred.example", expectedSha: sha, fetcher: mockSite({
    "/build-info.json": Response.json({ commit: sha }, { headers: { "cache-control": "public, max-age=3600" } }),
  }) });
  assert.equal(report.ok, false);
  assert.ok(report.failures.includes("/build-info.json: Build metadata must not be cached"));
});

test("rejects a non-string build revision even when no expected revision is supplied", async () => {
  for (const commit of [[sha], null, 123, {}]) {
    const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite({
      "/build-info.json": Response.json({ commit }, { headers: { "cache-control": "no-store" } }),
    }) });
    assert.equal(report.ok, false, JSON.stringify(commit));
    assert.ok(report.failures.includes("/build-info.json: Missing build commit SHA"));
  }
});

test("rejects redirects from installed launch back to the browser homepage", async () => {
  const report = await inspectSite({ fetcher: mockSite({
    "/app/": new Response(null, { status: 302, headers: { location: "/" } }),
  }) });
  assert.deepEqual(report.failures, ["/app/: Installed app launch redirected"]);
});

test("rejects installed identity, launch, scope, orientation and icon regressions independently", async () => {
  const unexpected = "Unexpected installed app identity, start URL or scope";
  for (const [manifest, message] of [
    [{ ...app, scope: "/" }, unexpected],
    [{ ...app, id: undefined }, unexpected],
    [{ ...app, start_url: "/" }, unexpected],
    [{ ...app, orientation: "portrait" }, "PWA is orientation locked"],
    [{ ...app, icons: [{ purpose: "any" }] }, "No maskable icon"],
  ]) {
    const report = await inspectSite({ origin: "https://qred.example", fetcher: mockSite({
      "/manifest.json": Response.json(manifest),
    }) });
    assert.equal(report.ok, false);
    assert.ok(report.failures.includes("/manifest.json: " + message));
  }
});

test("writes only the Cloudflare Workers or Pages revision into the static build", () => {
  const cwd = mkdtempSync(join(tmpdir(), "qred-build-info-"));
  const script = fileURLToPath(new URL("../../frontend/scripts/writeBuildInfo.mjs", import.meta.url));
  try {
    mkdirSync(join(cwd, "build"));
    const pagesSha = "b".repeat(40);
    const env = { ...process.env, WORKERS_CI_COMMIT_SHA: sha, CF_PAGES_COMMIT_SHA: pagesSha,
      GITHUB_SHA: "c".repeat(40) };
    const readResult = () => JSON.parse(readFileSync(join(cwd, "build/build-info.json"), "utf8"));
    execFileSync(process.execPath, [script], { cwd, env });
    assert.deepEqual(readResult(), { commit: sha });
    delete env.WORKERS_CI_COMMIT_SHA;
    execFileSync(process.execPath, [script], { cwd, env });
    assert.deepEqual(readResult(), { commit: pagesSha });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("accepts default monitoring and an explicit site and revision", () => {
  assert.deepEqual(parseSmokeArgs([]), { origin: "https://qred.org", expectedSha: undefined });
  assert.deepEqual(parseSmokeArgs(["--site", "https://qred.example", "--expected-sha", sha]),
    { origin: "https://qred.example", expectedSha: sha });
  assert.equal(parseSmokeArgs(["--expected-sha=" + sha]).expectedSha, sha);
});
test("rejects malformed smoke options instead of silently using defaults", () => {
  for (const args of [["--expected-sha"], ["--expected-sha="], ["--expected-sha", "abcd"],
    ["--expect-sha", sha], ["--site"], ["--site="], ["--site", " "], [sha]]) {
    assert.throws(() => parseSmokeArgs(args), undefined, JSON.stringify(args));
  }
});

test("CLI rejects a missing expected revision before making requests", () => {
  const script = fileURLToPath(new URL("./check_live_site.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [script, "--expected-sha"], {
    timeout: 5000, stdio: "pipe",
  }), error => error.status === 1 && String(error.stderr).includes("FAIL") &&
    String(error.stderr).includes("--expected-sha"));
});

test("live notice expectations include reviewed consolidated and component attribution", async () => {
  const rows = await reviewedNoticeExpectations();
  assert.equal(rows.length, 38);
  assert.ok(rows.some(([path, sha]) => path === "OCR-WORKER-THIRD-PARTY-NOTICES.txt" && sha === "0841506eb4c601ea828dc606856561b1e101d0361a0a878e3d535f7855bd7a25"));
  assert.deepEqual(rows.find(([path]) => path === "ocr/v1/worker.min.js.LICENSE.txt"),
    ["ocr/v1/worker.min.js.LICENSE.txt", "45f54171aeaa1d10c0c1a66f374b7bba1f02472b1487fbe892eec04f840002ac"]);
  assert.equal(new Set(rows.map(([path]) => path)).size, rows.length);
  assert.ok(rows.every(([, hash]) => /^[0-9a-f]{64}$/.test(hash)));
  for (const path of ["THIRD-PARTY-NOTICES.txt", "registry/universal-verify/trust-list.json",
    "registry/universal-verify/release.json", "registry/universal-verify/LICENSE.txt",
    "registry/fdic/domains.json", "registry/fdic/release.json",
    "registry/ror/domains.json", "registry/ror/release.json", "registry/crl/lists.json", "registry/crl/release.json",
    "registry/dotgov/domains.json", "registry/dotgov/release.json", "registry/state-mdl/authorities.json",
    "registry/vci/vci_snapshot.json", "registry/vci/vci_snapshot.sig", "registry/vci/vci_snapshot.crt",
    "registry/vci/release.json", "ocr/v1/LICENSE-tessdata-best.txt",
    "ocr/v1/LICENSE-naptha-tessdata.txt", "ocr/v1/NOTICE-english-model.txt",
    "ocr/v1/english-package.json", "pdfjs/6.5.438/wasm/LICENSE_QUICKJS"]) {
    assert.ok(rows.some(([name]) => name === path));
  }
  assert.ok(rows.every(([path]) => !path.endsWith(".wasm.js") && !path.endsWith(".gz")));
  assert.equal(parseSmokeArgs(["--check-notices"]).checkNotices, true);
});

test("live notice probe requires exact bytes and rejects absent, stale, HTML or redirected notices", async () => {
  const path = "/THIRD-PARTY-NOTICES.txt";
  const bytes = Buffer.from("\uFEFFSynthetic license\r\nCopyright fixture\r\n");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const noticeExpectations = [[path.slice(1), hash]];
  const probe = response => inspectSite({ origin: "https://qred.example",
    fetcher: mockSite({ [path]: response }), checkNotices: true, noticeExpectations });
  assert.equal((await probe(new Response(bytes))).ok, true);
  for (const [response, error] of [
    [new Response("Not found", { status: 404 }), "expected HTTP 200"],
    [new Response(bytes.subarray(0, -1)), "notice bytes differ"],
    [new Response("<html>QRed</html>"), "notice bytes differ"],
    [new Response(null, { status: 302, headers: { location: "/security" } }), "Unexpected notice destination"],
  ]) {
    const report = await probe(response);
    assert.equal(report.ok, false);
    assert.ok(report.failures.some(message => message.startsWith(path + ":") && message.includes(error)));
  }
  for (const rows of [[], [["THIRD-PARTY-NOTICES.txt", "bad"]], [["ocr/../LICENSE", hash]],
    [["registry/universal-verify/unreviewed.json", hash]], [["registry/vci/other.json", hash]]]) {
    await assert.rejects(inspectSite({ origin: "https://qred.example", fetcher: mockSite(),
      checkNotices: true, noticeExpectations: rows }), /reviewed notice expectation/);
  }
});


test("notice probe brackets notice bytes with the same uncached deployment revision", async () => {
  const path = "/THIRD-PARTY-NOTICES.txt";
  const bytes = Buffer.from("Synthetic license");
  const noticeExpectations = [[path.slice(1), createHash("sha256").update(bytes).digest("hex")]];
  for (const change of [false, true]) {
    let metadataRequests = 0;
    const requests = [];
    const mock = mockSite({ [path]: new Response(bytes) });
    const report = await inspectSite({ origin: "https://qred.example", checkNotices: true,
      noticeExpectations, fetcher: async href => {
        const requested = new URL(href).pathname;
        requests.push(requested);
        if (requested === "/build-info.json") {
          metadataRequests++;
          return Response.json({ commit: change && metadataRequests === 2 ? "b".repeat(40) : sha },
            { headers: { "cache-control": "no-store" } });
        }
        return mock(href);
      } });
    assert.equal(metadataRequests, 2);
    assert.ok(requests.indexOf("/build-info.json") < requests.indexOf(path));
    assert.equal(requests.at(-1), "/build-info.json");
    assert.equal(report.ok, !change);
    if (change) assert.ok(report.failures.some(error => error.includes("result inconclusive")));
    else assert.ok(report.passed.some(entry => entry.buildCommitAfterNotices === sha));
  }
});

test("overall probe cancellation stops further HTTP requests and cannot report success", async () => {
  const controller = new AbortController();
  const mock = mockSite();
  let calls = 0;
  const report = await inspectSite({ origin: "https://qred.example", signal: controller.signal,
    fetcher: async (href, options) => {
      calls++;
      assert.equal(options.signal.aborted, false);
      const response = await mock(href);
      controller.abort();
      assert.equal(options.signal.aborted, true);
      return response;
    } });
  assert.equal(calls, 1);
  assert.equal(report.ok, false);
  assert.ok(report.failures.every(error => error.includes("Overall probe deadline exceeded or cancelled")));
});

test("the clean-checkout deployment probe can check every registry file without npm packages", async () => {
  // The scheduled smoke job intentionally has no frontend install. Running this test
  // only after npm ci would otherwise hide accidental imports of the audit builder.
  const probe = new URL("./check_live_site.mjs", import.meta.url).href;
  const output = execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from "node:module";
    registerHooks({
      resolve(specifier, context, next) {
        const result = next(specifier, context);
        if (result.url.includes("/node_modules/")) throw Error("Unexpected package " + specifier);
        return result;
      },
    });
    const { reviewedNoticeExpectations } = await import(${JSON.stringify(probe)});
    console.log(JSON.stringify(await reviewedNoticeExpectations()));
  `], { encoding: "utf8", stdio: "pipe" });
  assert.deepEqual(JSON.parse(output), await reviewedNoticeExpectations());
});

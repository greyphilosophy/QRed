// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { stateAuthorities, trustList } from "../src/mdoc/mobileTrustData.js";
import { checkSnapshot, monitorSources } from "./updateStateMdl.mjs";

const { AbortSignal, DOMException, Response, URL } = globalThis;
const [co, ga, il, oh, pr] = stateAuthorities;
const prPem = trustList.find(row => row.issuer_id === pr.issuerId).certificates[0].data;
const ilPage = `Download the <a href="${il.certificateUrl}">IACA certificate</a> for Mobile ID Check.`;
const ohPage = `<a href="${new URL(oh.certificateUrl).pathname}">Download IACA Certificate</a> SHA256: ${oh.pemSha256}`;
const prPage = `<a href="${pr.certificateUrl}">Descargar el Certificado</a>`;
const bytes = "Synthetic archive bytes";
const archiveSha256 = createHash("sha256").update(bytes).digest("hex");
const rows = stateAuthorities.map(row => row.archiveSha256 ? { ...row, archiveSha256 } : row);

it("checks the published state certificates locally and requires the reviewed pins and source locations", async () => {
  await expect(checkSnapshot(stateAuthorities)).resolves.toBeUndefined();
  for (const data of [
    [co, co], [ga], [co, ga, ga], [{ ...co, certificate: ga.certificate }, ga],
    [{ ...co, certificateRef: "another.json" }, ga], [{ ...co, issuerId: ga.issuerId }, ga],
    [co, { ...ga, checkedAt: "yesterday" }], [co, { ...ga, publishedMonth: "2026-13" }],
    [co, { ...ga, issuer: co.issuer }], [co, { ...ga, certificate: ga.certificate.slice(4) }],
    [co, { ...ga, sha256: co.sha256 }], [co, { ...ga, archiveSha256: "" }],
    [co, { ...ga, issuerId: co.issuerId }], [co, { ...ga, source: "https://dds.georgia.gov.example.org/" }],
    [co, { ...ga, certificateUrl: "https://dds.georgia.gov@evil.invalid/download" }],
  ]) await expect(checkSnapshot([...data, il, oh, pr])).rejects.toThrow();
  for (const changed of [
    [{ ...oh, pemSha256: pr.pemSha256 }, pr], [oh, { ...pr, sha256: oh.sha256 }],
    [oh, { ...pr, certificateRef: "unverified.json" }], [{ ...oh, publishedMonth: "2024-03" }, pr],
    [{ ...oh, certificateUrl: pr.certificateUrl }, pr], [oh, { ...pr, source: oh.source }],
    [oh, { ...pr, archiveSha256 }], [oh, { ...pr, pemSha256: "" }], [oh], [pr, pr],
  ]) await expect(checkSnapshot([co, ga, il, ...changed])).rejects.toThrow();
  for (const change of [
    { issuerId: oh.issuerId }, { archiveSha256: "" }, { pemSha256: pr.pemSha256 },
    { source: oh.source }, { certificateUrl: ga.certificateUrl }, { sha256: co.sha256 },
  ]) await expect(checkSnapshot([co, ga, { ...il, ...change }, oh, pr])).rejects.toThrow();
});

function publishedSources() {
  return vi.fn(async url => {
    if (url === co.source) return new Response(`<a href="${new URL(co.certificateUrl).pathname}"><strong>New IACA Root Certificate</strong></a>`);
    if (url === ga.source) return new Response(`<a href="${ga.certificateUrl}"><span>IACA Root Certificate Here (Newest Version)</span></a>
      <a href="https://example.org/">IACA Root Certificate (Previous Version)</a>`);
    if (url === il.source) return new Response(ilPage);
    if (url === oh.source) return new Response(ohPage);
    if (url === pr.source) return new Response(prPage);
    if (url === pr.certificateUrl) return new Response(prPem);
    return new Response(bytes);
  });
}

it("checks the latest link and exact archive bytes without following archive or website data", async () => {
  const get = publishedSources();
  await monitorSources(rows, get);
  expect(get.mock.calls.map(([url]) => url)).toEqual(rows.flatMap(row => [row.source, row.certificateUrl]));
  for (const [, options] of get.mock.calls) {
    expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  }
});

it("signals review on a rotated or missing link, blocked response, changed or oversized download", async () => {
  const link = `<a href="${co.certificateUrl}">IACA Root Certificate</a>`;
  for (const page of [
    new Response(`<a href="https://example.org/">IACA Root Certificate</a>${link}`),
    new Response(link.replace("IACA", "Previous IACA")), new Response("<html/>"),
    new Response(link, { status: 302 }), new Response(new Uint8Array(1024 * 1024)),
  ]) {
    const get = vi.fn(async () => page);
    await expect(monitorSources(rows, get)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(1);
  }
  for (const archive of [new Response("changed"), new Response(new Uint8Array(128 * 1024))]) {
    const get = vi.fn().mockResolvedValueOnce(new Response(link)).mockResolvedValueOnce(archive);
    await expect(monitorSources(rows, get)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(2);
  }
});

it("monitors the Illinois link, Ohio fingerprint and Puerto Rico PEM while fetching only pinned URLs", async () => {
  for (const [authority, page] of [
    [il, ilPage.replace("IACAroot.zip", "IACAroot-new.zip")],
    [il, ilPage + ilPage],
    [oh, ohPage.replace(oh.pemSha256, pr.pemSha256)],
    [oh, ohPage.split(" SHA256")[0]],
    [pr, prPage.replace(pr.certificateUrl, "https://example.org/other.pem")],
  ]) {
    const get = vi.fn(async () => new Response(page));
    await expect(monitorSources([authority, ...rows.filter(r => r.province !== authority.province)], get)).rejects.toThrow();
    expect(get.mock.calls.map(([url]) => url)).toEqual([authority.source]);
  }
  for (const [authority, page, changed] of [[pr, prPage, prPem + "x"], [il, ilPage, "new archive"]]) {
    const get = vi.fn().mockResolvedValueOnce(new Response(page)).mockResolvedValueOnce(new Response(changed));
    await expect(monitorSources([authority, ...rows.filter(r => r.province !== authority.province)], get))
      .rejects.toThrow(authority.province + " download changed");
    expect(get).toHaveBeenCalledTimes(2);
  }
});

it.each([
  new DOMException("Timeout", "TimeoutError"),
  new TypeError("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }),
])("retries a timeout once with a fresh deadline on the same reviewed URL (%#)", async error => {
  const get = publishedSources().mockRejectedValueOnce(error);
  await monitorSources(rows, get);
  expect(get.mock.calls.map(([url]) => url)).toEqual([co.source, ...rows.flatMap(row => [row.source, row.certificateUrl])]);
  expect(get.mock.calls[1][1].signal).not.toBe(get.mock.calls[0][1].signal);
  expect(get.mock.calls[1][1]).toMatchObject({ credentials: "omit", redirect: "error" });
});

it("checks later jurisdictions but fails the audit with each timed-out source named", async () => {
  const get = publishedSources();
  const blocked = [il.source, oh.certificateUrl];
  const fetcher = vi.fn(async url => {
    if (blocked.includes(url)) throw new DOMException("Timeout", "TimeoutError");
    return get(url);
  });
  await expect(monitorSources(rows, fetcher)).rejects.toThrow(/US-IL.*www\.ilsos\.gov.*US-OH.*bmvonline\.dps\.ohio\.gov/);
  const urls = fetcher.mock.calls.map(([url]) => url);
  expect(urls.at(-1)).toBe(pr.certificateUrl);
  for (const url of rows.flatMap(row => [row.source, row.certificateUrl])) {
    expect(urls.filter(item => item === url)).toHaveLength(blocked.includes(url) ? 2 : 1);
  }
});

it("still detects changed certificate bytes after a publication timeout", async () => {
  const timeout = new DOMException("Timeout", "TimeoutError");
  const get = publishedSources().mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
    .mockResolvedValueOnce(new Response("rotated"));
  await expect(monitorSources(rows, get)).rejects.toThrow("US-CO download changed");
  expect(get.mock.calls.map(([url]) => url)).toEqual([co.source, co.source, co.certificateUrl]);
});

const warnIllinois = { warnPageTimeout: "US-IL" };

function timeoutsAt(...urls) {
  const get = publishedSources();
  return vi.fn(async url => {
    if (urls.includes(url)) throw new DOMException("Timeout", "TimeoutError");
    return get(url);
  });
}

it("requires the Illinois page by default and reports a missed link check only after verifying all downloads", async () => {
  await expect(monitorSources(rows, timeoutsAt(il.source))).rejects.toThrow("US-IL " + il.source);
  const get = timeoutsAt(il.source);
  await expect(monitorSources(rows, get, warnIllinois)).resolves.toEqual(["US-IL " + il.source]);
  expect(get.mock.calls.map(([url]) => url)).toEqual(rows.flatMap(row =>
    row.province === il.province ? [il.source, il.source, il.certificateUrl] : [row.source, row.certificateUrl]));
  await expect(monitorSources(rows, publishedSources(), warnIllinois)).resolves.toEqual([]);
});

it("keeps other pages and every certificate mandatory even after a missed Illinois page", async () => {
  for (const url of [co.source, oh.source, il.certificateUrl, pr.certificateUrl]) {
    await expect(monitorSources(rows, timeoutsAt(il.source, url), warnIllinois)).rejects.toThrow(url);
  }
  const get = timeoutsAt(il.source);
  await expect(monitorSources(rows, url =>
    url === il.certificateUrl ? new Response("changed") : get(url), warnIllinois)).rejects.toThrow("US-IL download changed");
});

it("rejects changed Illinois links and HTTP errors even when a page timeout would be reported separately", async () => {
  for (const page of [new Response(ilPage.replace("IACAroot", "NewRoot")), new Response("", { status: 403 })]) {
    const get = publishedSources();
    await expect(monitorSources(rows, url => url === il.source ? page : get(url), warnIllinois)).rejects.toThrow("US-IL");
  }
});

// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { stateAuthorities } from "../src/mdoc/mobileTrustData.js";
import { checkSnapshot, monitorSources } from "./updateStateMdl.mjs";

const { AbortSignal, Response, URL } = globalThis;
const [co, ga] = stateAuthorities;
const bytes = "Synthetic archive bytes";
const rows = stateAuthorities.map(row => ({ ...row, archiveSha256: createHash("sha256").update(bytes).digest("hex") }));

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
  ]) await expect(checkSnapshot(data)).rejects.toThrow();
});

it("checks the latest link and exact archive bytes without following archive or website data", async () => {
  const get = vi.fn(async url => {
    if (url === co.source) return new Response(`<a href="${new URL(co.certificateUrl).pathname}"><strong>New IACA Root Certificate</strong></a>`);
    if (url === ga.source) return new Response(`<a href="${ga.certificateUrl}"><span>IACA Root Certificate Here (Newest Version)</span></a>
      <a href="https://example.org/">IACA Root Certificate (Previous Version)</a>`);
    return new Response(bytes);
  });
  await monitorSources(rows, get);
  expect(get.mock.calls.map(([url]) => url)).toEqual([co.source, co.certificateUrl, ga.source, ga.certificateUrl]);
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

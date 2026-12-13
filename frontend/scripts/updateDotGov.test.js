// @vitest-environment node
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { checkSnapshot, domainsFromCsv, readSnapshot, update } from "./updateDotGov.mjs";

const { Response } = globalThis;
const header = "Domain name,Domain type,Organization name,Suborganization name,City,State,Security contact email";
const row = 'office.gov,City,"Town of ""Elm"", West",Other agency,Test,WA,private@example.test';
const parse = (...lines) => domainsFromCsv(Buffer.from([header, ...lines, ""].join("\r\n")));

it("extracts only domain registrations and organization names from the seven-column CISA feed", () => {
  expect(parse(row)).toEqual({ "office.gov": 'Town of "Elm", West' });
  expect(() => domainsFromCsv(Buffer.from("Domain name,Organization name\ninvalid.gov,Other\n"))).toThrow();
  expect(() => parse(row, row)).toThrow(/Duplicate CISA domain/);
  for (const bad of [row.replace("office.gov", "OFFICE.GOV"), row.replace("office.gov", "a.office.gov"),
    row.replace("office.gov", "office.gov.example"), row.replace("office.gov", "office。gov"),
    row.replace("West", "W\u202Eest"), row.replace("West", "user@example.test"), row.replace('West"', 'West'),
    row.replace('West"', 'West"xxx'), row + ",extra", row.slice(0, 30)]) {
    expect(() => parse(bad)).toThrow();
  }
});

it("requires the exact reviewed bytes, normalized domains, pinned commit and chronological dates", () => {
  const snapshot = readSnapshot();
  expect(() => checkSnapshot(snapshot)).not.toThrow();
  const { release, domains } = snapshot;
  const changed = Buffer.from(domains.toString().replace(/\.gov"/, ".gov.invalid\""));
  const sha256 = createHash("sha256").update(changed).digest("hex");
  expect(() => checkSnapshot({ domains: changed, release })).toThrow(/digest/);
  expect(() => checkSnapshot({ domains: changed, release: { ...release, sha256 } })).toThrow();
  for (const patch of [{ checkedAt: "2000-01-01T00:00:00.000Z" }, { commit: "main" }, { sourceSha256: "" }]) {
    expect(() => checkSnapshot({ domains, release: { ...release, ...patch } })).toThrow();
  }
});

it("downloads only a fixed, bounded, commit-specific public CSV and rejects retrograde revisions", async () => {
  const snapshot = readSnapshot();
  const meta = (sha, date) => Response.json([{ sha, commit: { committer: { date } } }]);
  const sha = "c".repeat(40);
  const date = snapshot.release.publishedAt;
  for (const response of [meta("../main", date), meta(sha, "2001-01-01T00:00:00Z"),
    meta(sha, "2099-01-01T00:00:00Z"), new Response(new Uint8Array(256 * 1024))]) {
    const fetcher = vi.fn().mockResolvedValueOnce(response);
    await expect(update(snapshot, fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  const previous = { ...snapshot, release: { ...snapshot.release, publishedAt: "2000-01-01T00:00:00.000Z" } };
  const feed = (name = "City") => Buffer.from(header + "\n" +
    Array.from({ length: 12000 }, (_, i) => `test${i}.gov,City,${name},,,WA,\n`).join(""));
  const fetcher = vi.fn(async url => url.includes("api.github.com") ? meta(sha, date) : new Response(feed()));
  const next = await update(previous, fetcher);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "https://api.github.com/repos/cisagov/dotgov-data/commits?path=current-full.csv&per_page=1",
    `https://raw.githubusercontent.com/cisagov/dotgov-data/${sha}/current-full.csv`,
  ]);
  for (const [, options] of fetcher.mock.calls) expect(options.redirect).toBe("error");
  expect(next.release.commit).toBe(sha);
  expect(await update(next, fetcher)).toBeNull();
  for (const value of [feed("Changed"), "truncated", new Uint8Array(4 * 1024 * 1024 + 1)]) {
    const changed = vi.fn().mockResolvedValueOnce(meta(sha, date)).mockResolvedValueOnce(new Response(value));
    await expect(update(next, changed)).rejects.toThrow();
  }
});

// @vitest-environment node
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { checkSnapshot, domainsFromInstitutions, readSnapshot, update } from "./updateFdic.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const bank = (id, site, name = "Example Bank") => ({
  data: { ID: String(id), CERT: id, NAME: name, WEBADDR: site }, score: 0,
});

it("preserves exact FDIC website hosts, including www, and discards ambiguous, missing and unusable sites", () => {
  const rows = [
    bank(1, "HTTPS://www.Bank.example/"), bank(2, "bank.example", "Other Bank"),
    bank(3, "http://branch.other.example"), bank(4, "shared.example"),
    bank(5, "SHARED.EXAMPLE/"), bank(6, "https://shared.example"),
    bank(7, "host.example"), bank(8, "host.example/another-bank"),
    bank(9, ""), bank(10, undefined),
    ...["a.example/bank", "b.example?param", "c.example#path", "u@d.example", "e.example:443",
      "https://https://f.example", "one.example; two.example", "g。example", "127.0.0.1",
      "banK.example", "xn--bank.example", "h.example."].map((site, i) => bank(i + 11, site)),
  ];
  const expected = {
    "www.bank.example": ["Example Bank", "1"], "bank.example": ["Other Bank", "2"],
    "branch.other.example": ["Example Bank", "3"],
  };
  expect(domainsFromInstitutions(rows)).toEqual(expected);
  expect(domainsFromInstitutions(rows.reverse())).toEqual(expected);
});

it("rejects ambiguous identifiers, untrusted name characters and unexpected record types", () => {
  const row = bank(8, "bank.example");
  for (const patch of [{ ACTIVE: 0 }, { ID: "9" }, { CERT: "8" }, { CERT: 0, ID: "0" }, { NAME: "" },
    { NAME: "B\u202Eank" }, { NAME: "<script>" }, { WEBADDR: ["bank.example"] }]) {
    expect(() => domainsFromInstitutions([{ data: { ...row.data, ...patch } }])).toThrow();
  }
  expect(() => domainsFromInstitutions([row, bank(8, "other.example")])).toThrow(/duplicate/);
});

const feed = () => ({
  meta: {
    total: 3100,
    parameters: { filters: "ACTIVE:1", fields: "NAME,CERT,WEBADDR", limit: "10000" },
    index: { name: "institutions_20250110100000", createTimestamp: "2025-01-10T13:06:45Z" },
  },
  totals: { count: 3100 },
  data: Array.from({ length: 3100 }, (_, i) => bank(i + 1, "bank" + i + ".example")),
});
const source = body => vi.fn(async () => Response.json(body));

it("downloads one bounded, fixed public feed and changes the directory only on a new revision with new data", async () => {
  const body = feed(), fetcher = source(body);
  const snapshot = await update(null, fetcher);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "https://api.fdic.gov/banks/institutions?filters=ACTIVE%3A1&fields=NAME%2CCERT%2CWEBADDR&limit=10000&format=json",
    expect.objectContaining({ redirect: "error", credentials: "omit" }));
  expect(snapshot.release.sourceSha256).toBe(digest(JSON.stringify(body)));
  expect(snapshot.release.publishedAt).toBe("2025-01-10T13:06:45.000Z");
  expect(await update(snapshot, fetcher)).toBeNull();
  body.data[0] = bank(1, "new.example");
  await expect(update(snapshot, fetcher)).rejects.toThrow(/changed/);
  body.meta.index.name = "institutions_20250109100000";
  body.meta.index.createTimestamp = "2025-01-09T13:06:45Z";
  await expect(update(snapshot, fetcher)).rejects.toThrow(/rollback/);
  body.meta.index.name = "institutions_20250111100000";
  await expect(update(snapshot, fetcher)).rejects.toThrow(/rollback/);
  body.meta.index.createTimestamp = "2025-01-11T13:06:45Z";
  const next = await update(snapshot, fetcher);
  expect(JSON.parse(next.domains)["new.example"]).toEqual(["Example Bank", "1"]);
  body.data[0] = bank(1, "bank0.example");
  expect(await update(snapshot, fetcher)).toBeNull();
});

it("rejects duplicate fields, truncated, oversized, misfiltered and future feeds before installation", async () => {
  for (const patch of [
    x => x.data.pop(), x => x.meta.total++, x => x.totals.count--,
    x => { x.meta.parameters.filters = "ACTIVE:0"; },
    x => { x.meta.index.createTimestamp = "2099-01-10T00:00:00Z"; },
    x => { x.meta.index.name = "locations_20250110100000"; },
    x => { x.data = []; x.meta.total = x.totals.count = 0; },
  ]) {
    const body = feed();
    patch(body);
    await expect(update(null, source(body))).rejects.toThrow();
  }
  const duplicate = JSON.stringify(feed()).replace('"CERT":1', '"CERT":9,"CERT":1');
  await expect(update(null, () => new Response(duplicate))).rejects.toThrow(/Duplicate/);
  await expect(update(null, () => new Response(new Uint8Array(2 * 1024 * 1024 + 1)))).rejects.toThrow(/Oversized/);
});

it("checks the shipped FDIC digest, canonical encoding, names, identifiers and dates offline", () => {
  const snapshot = readSnapshot();
  checkSnapshot(snapshot);
  const { release } = snapshot;
  const domains = Buffer.from(snapshot.domains.toString().replace('":[', '":["extra",'));
  expect(() => checkSnapshot({ domains, release })).toThrow(/digest/);
  expect(() => checkSnapshot({ domains, release: { ...release, sha256: digest(domains) } })).toThrow(/record/);
  const text = snapshot.domains.toString();
  for (const altered of [text.replace('":["', '":["<'), text.replace(/,"\d+"\]/, ',"0"]'), text + " "]) {
    const bytes = Buffer.from(altered);
    expect(() => checkSnapshot({ domains: bytes, release: { ...release, sha256: digest(bytes) } })).toThrow();
  }
  for (const patch of [{ index: "other" }, { sourceSha256: "" }, { checkedAt: "2000-01-01T00:00:00.000Z" }]) {
    expect(() => checkSnapshot({ ...snapshot, release: { ...release, ...patch } })).toThrow();
  }
});

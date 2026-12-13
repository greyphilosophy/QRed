// @vitest-environment node
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { downloadZip } from "client-zip";
import { expect, it, vi } from "vitest";
import { checkSnapshot, domainsFromArchive, readSnapshot, update } from "./updateRor.mjs";

const records = "https://zenodo.org/api/records/";
const filename = "v2.16-2026-11-19-ror-data";
const digest = (data, algorithm = "sha256") => createHash(algorithm).update(data).digest("hex");
const archive = async (lines, extra = []) => Buffer.from(await downloadZip([
  { name: filename + ".csv", input: ["id,status,domains,names.types.ror_display,links.type.website", ...lines, ""].join("\r\n") },
  { name: filename + ".json", input: "[]" },
  ...extra,
]).arrayBuffer());

it("uses active ROR domains only and withholds every ambiguous domain, even across case variants", async () => {
  const bytes = await archive([
    'https://ror.org/000000098,active,shared.example;unit.office.example,"Office, North",https://ignored.example',
    "https://ror.org/000000195,active,SHARED.example;campus.example,University,",
    "https://ror.org/000000292,active,shared.example,Third Office,",
    "https://ror.org/000000389,withdrawn,old.example,Closed,",
    "https://ror.org/000000486,inactive,inactive.example,Inactive,",
    "https://ror.org/000000583,active,,No domain,https://unknown.example",
  ]);
  expect(domainsFromArchive(bytes, filename)).toEqual({
    "unit.office.example": ["Office, North", "000000098"],
    "campus.example": ["University", "000000195"],
  });
});

it("rejects malformed CSV, unexpected ZIP members and invalid identities", async () => {
  const row = "https://ror.org/000000098,active,office.example,Office,";
  const bad = [row.replace("Office", "Of\u202Efice"), row.replace("org/", "org.evil.invalid/"),
    row.replace("office.example", "one.example/path"), row.replace("098", "099"),
    row.replace("active", "ambiguous"), row + ",", row + "\n" + row];
  for (const value of bad) {
    const bytes = await archive([value]);
    expect(() => domainsFromArchive(bytes, filename)).toThrow();
  }
  const bytes = await archive([row], [{ name: "../unexpected", input: "extra" }]);
  expect(() => domainsFromArchive(bytes, filename)).toThrow();
});

it("checks the reviewed bytes and structure even if someone recomputes the digest", () => {
  const snapshot = readSnapshot();
  expect(() => checkSnapshot(snapshot)).not.toThrow();
  const domains = Buffer.from(snapshot.domains.toString().replace('":[', '":["extra",'));
  expect(() => checkSnapshot({ ...snapshot, domains })).toThrow(/digest/);
  const release = { ...snapshot.release, sha256: digest(domains) };
  expect(() => checkSnapshot({ domains, release })).toThrow(/domain record/);
  for (const patch of [{ version: "3.0" }, { checkedAt: "2001-01-01T00:00:00.000Z" }, { record: "../latest" }]) {
    expect(() => checkSnapshot({ ...snapshot, release: { ...snapshot.release, ...patch } })).toThrow();
  }
});

function source(bytes, { location = "/api/records/24378467", changes, fileChanges } = {}) {
  const metadata = {
    id: 24378467, conceptrecid: "6347574", doi: "10.5281/zenodo.24378467", status: "published",
    metadata: { version: "v2.16", publication_date: "2026-11-19", access_right: "open", license: { id: "cc-zero" } },
    files: [{ key: filename + ".zip", checksum: "md5:" + digest(bytes, "md5"), size: bytes.length, ...fileChanges }],
    ...changes,
  };
  return vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
    .mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(new Response(bytes));
}

it("checks the Zenodo concept, release, bounds and archive checksum before reading any CSV", async () => {
  for (const patch of [
    { location: "https://other.example/api/records/24378467" }, { location: "/api/records/24378467?track" },
    { changes: { conceptrecid: "0000000" } }, { changes: { id: 24378466 } },
    { changes: { metadata: { access_right: "open", license: { id: "cc-by" } } } },
    { fileChanges: { key: "../archive.zip" } }, { fileChanges: { size: 65 * 1024 * 1024 } },
  ]) {
    const fetcher = source("bad", patch);
    await expect(update(null, fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(patch.location ? 1 : 2);
  }
  const bad = source("bad", { fileChanges: { checksum: "md5:" + "a".repeat(32) } });
  await expect(update(null, bad)).rejects.toThrow(/archive checksum/);
});

it("updates from a pinned record URL, skips unchanged archives and stops a rollback", async () => {
  const rows = Array.from({ length: 30000 }, (_, i) => "org" + i + ".example");
  const bytes = await archive([0, 1, 2, 3, 4, 5].map(i => {
    const id = "000000" + i + (98 - i * 3);
    return "https://ror.org/" + id + ",active," + rows.slice(i * 5000, i * 5000 + 5000).join(";") + ",Office,";
  }));
  const fetcher = source(bytes);
  const next = await update(null, fetcher);
  checkSnapshot(next);
  expect(next.release.sourceSha256).toBe(digest(bytes));
  expect(fetcher.mock.calls.map(([url, options]) => [url, options.redirect])).toEqual([
    [records + "6347574", "manual"], [records + "24378467", "error"],
    [records + "24378467/files/" + filename + ".zip/content", "error"],
  ]);
  const same = source(bytes);
  expect(await update(next, same)).toBeNull();
  expect(same).toHaveBeenCalledTimes(2);
  await expect(update(next, source("changed"))).rejects.toThrow(/changed record/);
  const newer = { ...next, release: { ...next.release, version: "2.17", record: "24378468" } };
  await expect(update(newer, source(bytes))).rejects.toThrow(/rollback/);
});

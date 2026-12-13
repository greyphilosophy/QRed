// @vitest-environment node
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { checkSnapshot, readSnapshot, readArchive, update, isNewer } from "./updateMobileTrust.mjs";

const name = "@universal-verify/trust-list";
const version = "0.2.0";
const publishedAt = "2026-10-14T15:39:56.454Z";
const tarball = "https://registry.npmjs.org/@universal-verify/trust-list/-/trust-list-0.2.0.tgz";
// Public npm signature fixture, independent of which snapshot is checked in.
const integrity = "sha512-J+tC0bYOZJm9Ds1cCADp8HY8LJJUxJat0gVj2w7x5PShWgHuEUHqFeDrA37/PMKjx+URGSGdaa1vO4blp1zWlw==";
const signatures = [{
  keyid: "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
  sig: "MEYCIQCRpNsgklFrjDsNVBSpdVt89K/w8v/RWjH9nAvcZc+4SAIhAImc6VBYIzGqKdLo+RRCGlFq143tQ2AtTEwgt9wlXpvj",
}];
const dist = { tarball, integrity, signatures };
const manifest = { name, version, license: "MPL-2.0" };
const metadata = { name, "dist-tags": { latest: version }, time: { [version]: publishedAt },
  versions: { [version]: { ...manifest, dist } } };
const snapshot = readSnapshot();
const current = { ...snapshot, release: { ...snapshot.release, version, integrity, publishedAt } };
const sha512 = bytes => "sha512-" + createHash("sha512").update(bytes).digest("base64");

it("checks the reviewed local files offline, including their exact bytes and dates", () => {
  expect(() => checkSnapshot(snapshot)).not.toThrow();
  expect(() => checkSnapshot({ ...snapshot, list: Buffer.concat([snapshot.list, Buffer.from(" ")]) })).toThrow(/digest/);
  expect(() => checkSnapshot({ ...snapshot, license: Buffer.from("unknown") })).toThrow(/license/);
  expect(() => checkSnapshot({ ...snapshot, release: { ...snapshot.release, checkedAt: "tomorrow" } })).toThrow();
  const { checkedAt, integrity, ...rest } = snapshot.release;
  expect(() => checkSnapshot({ ...snapshot, release: { ...rest, "checkedAt integrity": checkedAt + integrity } })).toThrow(/fields/);
});

it("rejects invalid data even if the local digest is recomputed", () => {
  const [one, two] = JSON.parse(snapshot.list);
  const oversized = Buffer.from(JSON.stringify(Array(65).fill(one)));
  const sha256 = createHash("sha256").update(oversized).digest("hex");
  expect(() => checkSnapshot({ ...snapshot, list: oversized, release: { ...snapshot.release, sha256 } })).toThrow(/issuer count/);
  const certificate = one.certificates[0];
  const entries = fields => [{ ...one, certificates: [{ ...certificate, ...fields }] }];
  for (const records of [[], [one, one], [one, { ...two, certificates: one.certificates }],
    [{ ...one, extra: "field" }], [{ ...one, certificates: [certificate, two.certificates[0]] }],
    [{ "certificates entity_type": "ambiguous", issuer_id: one.issuer_id, name: one.name }],
    entries({ data: certificate.data + certificate.data }),
    entries({ data: "invalid" }), entries({ data: certificate.data.padEnd(16 * 1024 + 1, "\n") }), entries({ source: "https://example.org/" }),
    entries({ source: "AAMVA_DTS" }), entries({ source: "https://example.gov.evil.invalid" })]) {
    const list = Buffer.from(JSON.stringify(records));
    const sha256 = createHash("sha256").update(list).digest("hex");
    expect(() => checkSnapshot({ ...snapshot, list, release: { ...snapshot.release, sha256 } })).toThrow();
  }
});

it("authenticates the npm metadata before downloading only the canonical archive, then checks SHA-512", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(new Response("tampered"));
  await expect(update(current, fetcher)).rejects.toThrow(/integrity/);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "https://registry.npmjs.org/@universal-verify%2ftrust-list", tarball,
  ]);
  for (const [, options] of fetcher.mock.calls) expect(options.redirect).toBe("error");
});

it("rejects changed signatures, origins, digests, release lines and oversized downloads before a second request", async () => {
  const altered = changes => Response.json({ ...metadata, versions: { [version]: { ...manifest, dist: { ...dist, ...changes } } } });
  for (const response of [altered({ signatures: [] }), altered({ signatures: [{ ...signatures[0], sig: "AQ==" }] }),
    altered({ integrity: sha512("unexpected") }), altered({ tarball: "https://example.org/data.tgz" }),
    Response.json({ ...metadata, "dist-tags": { latest: "0.3.0" } }),
    new Response(new Uint8Array(1024 * 1024 + 1))]) {
    const fetcher = vi.fn().mockResolvedValueOnce(response);
    await expect(update(current, fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});

it("compares patch numbers numerically and rejects rollback or changes to an existing release", () => {
  const old = { ...current.release, version: "0.2.9" };
  const next = { ...old, version: "0.2.10", integrity: sha512("new"), publishedAt: "2026-11-01T00:00:00.000Z" };
  expect(isNewer(old, old)).toBe(false);
  expect(isNewer(old, next)).toBe(true);
  expect(() => isNewer(next, old)).toThrow();
  expect(() => isNewer(old, { ...next, version: old.version })).toThrow();
  expect(() => isNewer(old, { ...old, sha256: "0".repeat(64) })).toThrow();
  expect(() => isNewer(old, { ...next, integrity })).toThrow();
  expect(() => isNewer(old, { ...next, version: "0.3.0" })).toThrow();
});

function member(file, data, type = "0") {
  const header = Buffer.alloc(512);
  header.write("package/" + file);
  header.write(data.length.toString(8).padStart(11, "0"), 124);
  header.write("        " + type, 148);
  header.write("ustar", 257);
  header.write(header.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

it("reads only regular data files from a bounded tar archive without executing package code", () => {
  const list = member("trust-list.json", snapshot.list);
  const files = [member("package.json", Buffer.from(JSON.stringify(manifest))), list,
    member("LICENSE", snapshot.license), member("index.js", Buffer.from("throw Error()"))];
  const archive = (...extra) => gzipSync(Buffer.concat([...files, ...extra, Buffer.alloc(1024)]));
  const read = bytes => readArchive(bytes, { ...current.release, integrity: sha512(bytes) });
  expect(read(archive()).list.equals(snapshot.list)).toBe(true);
  for (const bytes of [archive(list), archive(member("../bad", Buffer.alloc(0))), archive(member("link", Buffer.alloc(0), "2")),
    gzipSync(Buffer.concat(files)), gzipSync(Buffer.alloc(1024 * 1024 + 1))]) {
    expect(() => read(bytes)).toThrow();
  }
});

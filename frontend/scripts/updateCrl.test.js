// @vitest-environment node
import { Buffer } from "node:buffer";
import { createHash, X509Certificate } from "node:crypto";
import { Enumerated, Integer } from "asn1js";
import { Certificate, CertificateRevocationList } from "pkijs";
import { expect, it, vi } from "vitest";
import { checkSnapshot, chooseNewer, inspectList, mergeLists, readSnapshot, refreshPending, update } from "./updateCrl.mjs";
import originals from "../src/registry/universal-verify/trust-list.json" with { type: "json" };

const { AbortSignal, Response } = globalThis;
const snapshot = readSnapshot();
const rows = JSON.parse(snapshot.bytes);
const now = new Date(snapshot.release.checkedAt);
const decode = row => Buffer.from(row.der, "base64");
const copy = records => {
  const bytes = Buffer.from(JSON.stringify(records, null, 2) + "\n");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, release: { ...snapshot.release, sha256 } };
};

it("reconstructs every stored index from signed bytes using only the reviewed CA and the original check date", async () => {
  vi.useFakeTimers({ now: Date.parse("2100-01-01T00:00:00Z") });
  try {
    const verified = await checkSnapshot(snapshot);
    expect(verified).toEqual(rows);
    expect(verified.map(row => row.province)).toEqual(["US-CA", "US-CO", "US-GA", "US-GA", "US-HI", "US-MT", "US-NM", "US-OH", "US-PR"]);
    expect(new Set(verified.map(row => row.issuerSha256)).size).toBe(rows.length);
  } finally { vi.useRealTimers(); }
});

it.each(["US-HI", "US-PR"])("pins %s to the exact published path over HTTPS and checks the signed bytes", async province => {
  const row = rows.find(item => item.province === province);
  const pem = originals.find(item => item.issuer_id === row.issuerId).certificates[0].data;
  const root = new X509Certificate(pem);
  const certificate = Certificate.fromBER(root.raw);
  const point = certificate.extensions.find(ext => ext.extnID === "2.5.29.31").parsedValue.distributionPoints[0];
  const original = point.distributionPoint[0].value;
  expect(original).toMatch(/^http:\/\//);
  expect(row.source).toBe(original.replace(/^http:/, "https:"));
  expect(row.issuerSha256).toBe(createHash("sha256").update(root.raw).digest("hex"));
  const bad = decode(row);
  bad[bad.length - 1] ^= 1;
  await expect(checkSnapshot(copy(rows.map(item => item === row ? { ...item, der: bad.toString("base64") } : item))))
    .rejects.toThrow(/signature/);
});

it("rejects edited serials, substituted sources and tampering even with a recomputed digest", async () => {
  const [first, ...rest] = rows;
  const damaged = decode(first);
  damaged[damaged.length - 1] ^= 1;
  await expect(checkSnapshot(copy([{ ...first, der: damaged.toString("base64") }, ...rest]))).rejects.toThrow(/signature/);
  for (const patch of [
    { serials: [...first.serials, "ef"] }, { issuerSha256: rest[0].issuerSha256 },
    { source: "https://example.invalid/crl" }, { nextUpdate: "2100-01-01T00:00:00.000Z" },
    { checkedAt: first.nextUpdate }, { checkedAt: "2020-01-01T00:00:00.000Z" },
    { der: rest[0].der }, { der: Buffer.concat([decode(first), Buffer.of(0)]).toString("base64") },
  ]) await expect(checkSnapshot(copy([{ ...first, ...patch }, ...rest]))).rejects.toThrow();
  await expect(checkSnapshot(copy(rest))).rejects.toThrow(/missing/);
  await expect(checkSnapshot({ ...snapshot, release: { ...snapshot.release, sha256: "0".repeat(64) } }))
    .rejects.toThrow(/metadata/);
});

function example() {
  const metadata = rows.find(row => row.province === "US-OH");
  const pem = originals.find(item => item.issuer_id === metadata.issuerId).certificates[0].data;
  const cert = Certificate.fromBER(new X509Certificate(pem).raw);
  const list = CertificateRevocationList.fromBER(decode(metadata));
  return { metadata, list, inspect: () => inspectList(list, { cert, metadata }, metadata.checkedAt) };
}

it("only accepts complete direct lists with a signed issuer, bounded lifetime, key ID and counter", () => {
  expect(example().inspect().province).toBe("US-OH");
  for (const change of [
    list => { list.nextUpdate = undefined; },
    list => { list.nextUpdate.value = new Date(list.thisUpdate.value.getTime() + 101 * 86400000); },
    list => { list.signature.algorithmId = "1.2.3"; },
    list => { list.crlExtensions.extensions.pop(); },
    list => { list.crlExtensions.extensions[0].critical = true; },
    list => { list.crlExtensions.extensions.find(e => e.extnID === "2.5.29.35").parsedValue.keyIdentifier.valueBlock.valueHexView[0] ^= 1; },
    list => { list.crlExtensions.extensions.push({ extnID: "2.5.29.27" }); },
    list => { list.crlExtensions.extensions.push({ extnID: "2.5.29.28" }); },
  ]) {
    const { list, inspect } = example();
    change(list);
    expect(inspect).toThrow();
  }
});

it("indexes positive serials exactly and rejects ambiguous, indirect or removed entries", () => {
  const { list, inspect } = example();
  const entry = value => ({ userCertificate: new Integer({ value }), revocationDate: list.thisUpdate });
  list.revokedCertificates = [entry(128), entry(5)];
  expect(inspect().serials).toEqual(["5", "80"]);
  const extension = (extnID, value) => ({ ...entry(1), crlEntryExtensions: { extensions: [
    { extnID, critical: false, parsedValue: new Enumerated({ value }) },
  ] } });
  list.revokedCertificates = [extension("2.5.29.21", 9)];
  expect(inspect().serials).toEqual(["1"]);
  for (const entries of [
    [entry(0)], [entry(-2)], [entry(1), entry(1)], [extension("2.5.29.29", 1)], [extension("2.5.29.21", 8)],
  ]) {
    list.revokedCertificates = entries;
    expect(inspect).toThrow();
  }
});

it("requires increasing issue time and counter even beyond JavaScript number precision", () => {
  const old = { number: "9007199254740992", der: "old", thisUpdate: "2026-01-01" };
  const fresh = { number: "9007199254740993", der: "fresh", thisUpdate: "2026-02-01" };
  expect(chooseNewer(old, fresh)).toBe(fresh);
  expect(chooseNewer(old, { ...old })).toBe(old);
  expect(() => chooseNewer(fresh, old)).toThrow(/rollback/);
  expect(() => chooseNewer(old, { ...fresh, thisUpdate: old.thisUpdate })).toThrow(/rollback/);
  expect(() => chooseNewer(old, { ...fresh, number: old.number })).toThrow(/rollback/);
});

it("bounds anonymous requests, accepts PEM or DER and retains the reviewed copy on individual failures", async () => {
  const warn = vi.fn();
  const fetcher = vi.fn(async url => {
    const row = rows.find(item => item.source === url);
    if (row === rows[0]) return new Response("invalid");
    if (row === rows[1]) return new Response("-----BEGIN X509 CRL-----\n" + row.der + "\n-----END X509 CRL-----\n");
    return new Response(decode(row));
  });
  expect(await update(snapshot, fetcher, now, warn)).toBeNull();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(rows.map(r => r.source));
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(rows[0].source));
  expect(warn).toHaveBeenCalledTimes(1 + rows.slice(1).filter(row => Date.parse(row.nextUpdate) <= now).length);
  for (const [url, options] of fetcher.mock.calls) {
    expect(url).toMatch(/^https:\/\//);
    expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  }
  for (const body of [() => Response.redirect("https://elsewhere.test/"),
    () => new Response(Buffer.alloc(128 * 1024 + 1))]) {
    await expect(update(snapshot, body, now, warn)).rejects.toThrow(/all sources/);
  }
  await expect(update(snapshot, fetcher, new Date(now.getTime() + 101 * 86400000), warn)).rejects.toThrow(/all sources/);
  await expect(update(snapshot, fetcher, new Date(now.getTime() - 1), warn)).rejects.toThrow(/clock/);
});

it("advances issuers independently without replacing a newer pending list on download failure", () => {
  const list = (issuerSha256, number) => ({ issuerSha256, number: String(number), thisUpdate: "2026-12-0" + number,
    der: issuerSha256 + number });
  const pending = [list("a", 3), list("b", 1), list("c", 2)];
  const daily = [list("a", 1), list("b", 3), { ...pending[2], checkedAt: "later" }];
  const merged = mergeLists(pending, daily);
  expect(merged).toEqual([pending[0], daily[1], pending[2]]);
  expect(mergeLists(merged, daily)).toEqual(merged);
  for (const conflict of [{ ...pending[0], der: "different" }, { ...daily[0], thisUpdate: "2026-12-04" },
    { ...pending[0], number: "4", der: "same date" }, daily[1]]) {
    expect(() => mergeLists(pending, [conflict, ...daily.slice(1)])).toThrow();
  }
});

it("checks both signed snapshots and ignores repeated downloads", async () => {
  const later = new Date(+now + 1000);
  const again = { ...snapshot, release: { ...snapshot.release, checkedAt: later.toISOString() } };
  expect(await refreshPending(snapshot, again, later)).toBeNull();
  await expect(refreshPending(again, snapshot, later)).rejects.toThrow(/clock/);
  await expect(refreshPending(snapshot, again, now)).rejects.toThrow(/clock/);
  const bytes = decode(rows[0]);
  bytes[bytes.length - 1] ^= 1;
  const bad = copy([{ ...rows[0], der: bytes.toString("base64") }, ...rows.slice(1)]);
  await expect(refreshPending(bad, snapshot, now)).rejects.toThrow(/signature/);
  await expect(refreshPending(snapshot, bad, now)).rejects.toThrow(/signature/);
});

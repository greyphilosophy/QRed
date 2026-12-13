// @vitest-environment node
import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync } from "node:crypto";
import { expect, it, vi } from "vitest";
import { checkSnapshot, isNewer, readSnapshot, update, validateDirectory } from "./updateVci.mjs";

const { Response, AbortSignal } = globalThis;
const current = readSnapshot();
const data = JSON.parse(current.bytes);
const now = new Date(current.release.checkedAt);
const files = "https://raw.githubusercontent.com/the-commons-project/vci-directory/main/logs/";
const fetchFiles = (snapshot = current) => vi.fn(async url => new Response(
  url === files + "vci_snapshot.json" ? snapshot.bytes : snapshot.signature
));

it("verifies the exact published snapshot with a pinned certificate, independent of the offline build clock", () => {
  vi.useFakeTimers({ now: Date.parse("2100-01-01T00:00:00Z") });
  try {
    expect(checkSnapshot(current).time).toBe(data.time);
  } finally { vi.useRealTimers(); }
  // Recomputing the release hash cannot make an altered list authoritative.
  const bytes = Buffer.concat([current.bytes, Buffer.from("\n")]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  expect(() => checkSnapshot({ ...current, bytes, release: { ...current.release, sha256 } })).toThrow(/signature/);
  expect(() => checkSnapshot({ ...current, certificate: Buffer.from("new signer") })).toThrow(/pin/);
  expect(() => checkSnapshot({ ...current, signature: current.signature.subarray(1) })).toThrow(/signature/);
  for (const patch of [{ sha256: "a".repeat(64) }, { publishedAt: "2020-01-01T00:00:00Z" },
    { checkedAt: "2020-01-01T00:00:00.000Z" }, { checkedAt: "2100-01-01T00:00:00.000Z" }, { checkedAt: "bad" }, { extra: 1 }]) {
    expect(() => checkSnapshot({ ...current, release: { ...current.release, ...patch } })).toThrow();
  }
});

it("only requests the signed bytes and signature from fixed URLs and never rewrites an unchanged release", async () => {
  const fetcher = fetchFiles();
  await expect(update(current, fetcher, now)).resolves.toBeNull();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([files + "vci_snapshot.json", files + "vci_snapshot.sig"]);
  for (const [, options] of fetcher.mock.calls) {
    expect(options).toMatchObject({ redirect: "error", credentials: "omit" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  }
});

it("rejects incomplete, oversized, redirected or mismatched deliveries", async () => {
  for (const fetcher of [
    async () => new Response(null, { status: 404 }),
    async () => Response.redirect("https://elsewhere.test/"),
    fetchFiles({ ...current, signature: Buffer.alloc(1024) }),
    fetchFiles({ ...current, bytes: Buffer.alloc(2 * 1024 * 1024 + 1) }),
    fetchFiles({ ...current, signature: current.signature.subarray(1) }),
  ]) await expect(update(current, fetcher, now)).rejects.toThrow();
});

it("rejects stale downloads, rollback, changed equal-time data, or a last-retrieved rollback under a new date", () => {
  const day = 86_400_000;
  const date = offset => new Date(now.getTime() + offset * day);
  const time = offset => date(offset).toISOString().replace(/\.\d+Z$/, "Z");
  const snapshot = (version, retrieved, key = "example") => ({
    time: time(version), sha256: key,
    issuerInfo: [{ issuer: { iss: "https://example.test" }, lastRetrieved: time(retrieved) }],
  });
  const previous = snapshot(-3, -3), next = snapshot(-1, -2);
  expect(isNewer(previous, next, now)).toBe(true);
  expect(isNewer(next, next, now)).toBe(false);
  expect(() => isNewer(previous, next, date(8))).toThrow();
  expect(() => isNewer(previous, next, date(-2))).toThrow();
  expect(() => isNewer(next, previous, now)).toThrow();
  expect(() => isNewer(previous, snapshot(-3, -3, "changed"), now)).toThrow();
  expect(() => isNewer(previous, snapshot(-1, -4), now)).toThrow();
});

it("accepts shared keys across issuers but rejects ambiguity, invalid keys, bad counters and unexpected fields", () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { crv, kty, x, y } = publicKey.export({ format: "jwk" });
  const kid = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
  const key = { alg: "ES256", kty, crv, use: "sig", kid, x, y };
  const row = { issuer: { name: "Example", iss: "https://example.test" }, lastRetrieved: data.time, keys: [key] };
  const other = { ...row, issuer: { ...row.issuer, iss: "https://example.test/other" } };
  const check = (...issuerInfo) => validateDirectory({ ...data, issuerInfo });
  expect(() => check(row, other)).not.toThrow();
  expect(() => check({ ...row, keys: [{ ...key, crlVersion: 1 }],
    crls: [{ kid, method: "rid", ctr: 1, rids: ["example.123"] }] })).not.toThrow();
  expect(() => check(row, row)).toThrow();
  expect(() => check(...Array(2049).fill(row))).toThrow();
  expect(() => check()).toThrow();
  for (const fields of [{ extra: 1 }, { lastRetrieved: "2100-01-01T00:00:00Z" }, { keys: [key, key] },
    { keys: [] }, { issuer: { ...row.issuer, iss: "https://user@example.test" } },
    { crls: [{ kid: key.kid, method: "rid", ctr: 1, rids: [] }] }]) {
    expect(() => check({ ...row, ...fields })).toThrow();
  }
  for (const fields of [{ alg: "none" }, { kid: "not-a-thumbprint" }, { d: "private" },
    { hasPrivateKey: true }, { crlVersion: 1 }, { x: key.x + "=" }]) {
    expect(() => check({ ...row, keys: [{ ...key, ...fields }] })).toThrow();
  }
});

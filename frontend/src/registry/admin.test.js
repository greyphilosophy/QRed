import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey, generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { execPath, platform } from "node:process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CompactSign } from "jose";
import { encode } from "base58-universal";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { administer } from "../../scripts/issuerRegistry.mjs";
import { authenticateRegistry } from "./protocol.js";

const authority = "fictional-county", id = "did:web:records.example";
const dates = { effectiveAt: "2020-01-01T00:00:00Z", expiresAt: "2100-01-01T00:00:00Z" };
function method(name) {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const publicKeyMultibase = "z" + encode(Uint8Array.of(0x80, 0x24,
    2 | (Buffer.from(y, "base64url").at(-1) & 1), ...Buffer.from(x, "base64url")));
  return { id: id + "#" + name, publicKeyMultibase, ...dates, state: "active" };
}

let dir, journal, key, pin, issuer;
const path = file => join(dir, file);
function json(value) {
  const file = path("input.json");
  writeFileSync(file, JSON.stringify(value));
  return file;
}
const run = (command, ...args) => administer(command, journal, ...args);
const verify = (file, anchor = pin) => authenticateRegistry(readFileSync(file, "utf8"),
  { authority, minimumVersion: 25, anchors: [anchor] });
async function approve() {
  const { digest } = await run("review", id);
  await run("approve", id, digest);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "qred-admin-"));
  journal = path("history");
  key = path("first.pem");
  pin = await administer("keygen", key, "first");
  await run("init", authority, json(pin), "25");
  issuer = { id, organization: "Fictional Office", domain: "records.example", jurisdiction: "Utopia",
    credentialTypes: ["BirthCertificateCredential"], ...dates, state: "active", keys: [method("one")] };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("exports only reviewed records and preserves signed history through rotation, suspension and revocation", async () => {
  await run("add", json(issuer));
  const first = await run("review", id);
  expect(first).toMatchObject({ proposal: issuer, current: null });
  await run("sign", key);
  const initial = path("initial.jws");
  await run("export", initial);
  expect(await verify(initial)).toMatchObject({ version: 25, issuers: [] });

  // A later edit must invalidate the earlier review, even under the same identifier.
  issuer.credentialTypes.push("MarriageCertificateCredential");
  await run("add", json(issuer));
  await expect(run("approve", id, first.digest)).rejects.toThrow(/Review/);
  await approve();
  await run("sign", key);
  const firstKey = { ...issuer.keys[0] };
  delete firstKey.state;
  const published = { ...issuer, keys: [firstKey] };
  expect(await run("audit", "26")).toMatchObject({ schema: 3, version: 26, issuers: [published] });

  const next = method("two");
  await run("rotate", id, issuer.keys[0].id, json(next));
  await approve();
  const { candidate } = await run("validate");
  const [previous, current] = candidate.issuers[0].keys;
  expect(previous).toEqual({ ...firstKey, expiresAt: previous.expiresAt });
  expect(Date.parse(previous.expiresAt)).toBeLessThanOrEqual(Date.now());
  expect({ ...current, state: "active" }).toEqual(next);
  expect(current).not.toHaveProperty("state");
  await expect(run("update", json(issuer))).rejects.toThrow(/historical/);
  await run("sign", key);
  const rotated = path("rotated.jws");
  await run("export", rotated);
  expect((await verify(rotated)).issuers).toEqual(candidate.issuers);

  const updated = { ...candidate.issuers[0], organization: "Fictional Bureau" };
  await run("update", json(updated));
  const { digest } = await run("review", id);
  await run("suspend", id);
  await expect(run("export", path("obsolete.jws"))).rejects.toThrow(/fresh/);
  await expect(run("approve", id, digest)).rejects.toThrow(/Review/);
  expect((await run("validate")).candidate.issuers[0].state).toBe("suspended");
  await run("update", json(updated));
  await approve();
  await run("revoke", id);
  await expect(run("update", json(updated))).rejects.toThrow(/Revoked/);
  await run("sign", key);
  expect((await run("audit", "28")).issuers[0]).toEqual({ ...updated, state: "revoked" });
  expect((await run("audit", "26")).issuers[0]).toEqual(published);
});

it("requires explicit authority rotation and keeps private material out of the journal and CLI output", async () => {
  const second = path("second.pem");
  const script = fileURLToPath(new URL("../../scripts/issuerRegistry.mjs", import.meta.url));
  const cli = (...args) => spawnSync(execPath, [script, ...args], { encoding: "utf8" });
  const result = cli("keygen", second, "second");
  expect(result.status, result.stderr).toBe(0);
  const replacement = JSON.parse(result.stdout);
  expect(Object.keys(replacement.jwk).sort()).toEqual(["alg", "kty", "pub"]);
  expect(replacement.jwk.alg).toBe("ML-DSA-65");
  if (platform !== "win32") expect(statSync(second).mode & 0o777).toBe(0o600);
  const secret = readFileSync(second, "utf8").split("\n")[1];
  expect(cli("keygen", second, "overwrite").status).toBe(1);
  await run("sign", key);
  await expect(run("sign", second)).rejects.toThrow(/Wrong authority/);
  await run("authority", json(replacement));
  await expect(run("authority", json(pin))).rejects.toThrow(/fresh/);
  await expect(run("sign", key)).rejects.toThrow(/Wrong authority/);
  const signed = cli("sign", journal, second);
  expect(signed.status, signed.stderr).toBe(0);
  const file = path("latest.jws");
  await run("export", file);
  expect((await verify(file, replacement)).version).toBe(26);
  await expect(verify(file)).rejects.toThrow();
  expect((await run("audit", "25")).version).toBe(25);
  const audit = cli("audit", journal);
  expect(JSON.parse(audit.stdout).events.map(e => e.action)).toEqual(["init", "sign", "authority", "sign"]);
  expect(audit.stdout + signed.stdout + signed.stderr + result.stdout + result.stderr).not.toContain(secret);
  writeFileSync(path(".git"), "simulated worktree");
  await expect(administer("keygen", path("blocked.pem"), "bad")).rejects.toThrow(/outside/);
});

it("rejects altered administrative events before signing or public export", async () => {
  await run("add", json(issuer));
  await approve();
  await run("sign", key);
  const file = join(journal, "0000000002.json");
  writeFileSync(file, readFileSync(file, "utf8").replace("Fictional Office", "Impersonator"));
  await expect(run("sign", key)).rejects.toThrow(/checksum/);
  await expect(run("export", path("bad.jws"))).rejects.toThrow(/checksum/);
});

it("refuses invalid points, substitution under an existing method and reactivation of a revoked key", async () => {
  const impossible = "z" + encode(Uint8Array.of(0x80, 0x24, 2, ...new Uint8Array(32).fill(255)));
  await expect(run("add", json({ ...issuer, keys: [{ ...issuer.keys[0], publicKeyMultibase: impossible }] })))
    .rejects.toThrow();
  await run("add", json(issuer));
  await approve();
  await expect(run("update", json({ ...issuer, keys: [method("one")] }))).rejects.toThrow(/historical/);
  await run("update", json({ ...issuer, keys: [{ ...issuer.keys[0], state: "revoked" }] }));
  await approve();
  const [excluded] = (await run("validate")).candidate.issuers[0].keys;
  expect(excluded.expiresAt).toBe(excluded.effectiveAt);
  await expect(run("update", json(issuer))).rejects.toThrow(/historical/);
});

it("migrates an existing ES256 journal, preserves signed history and refuses a downgrade", async () => {
  journal = path("legacy-journal");
  const legacyKey = path("legacy.pem");
  const legacy = await administer("keygen", legacyKey, "legacy", "ES256");
  await run("init", authority, json(legacy), "25");
  await run("sign", legacyKey);
  await run("authority", json(pin));
  await expect(run("export", path("stale.jws"))).rejects.toThrow(/fresh/);
  await expect(run("sign", legacyKey)).rejects.toThrow(/Wrong authority/);
  await run("sign", key);
  const file = path("migrated.jws");
  await run("export", file);
  expect(await verify(file)).toMatchObject({ version: 26 });
  await expect(verify(file, legacy)).rejects.toThrow();
  const other = await administer("keygen", path("old-alg.pem"), "different", "ES256");
  await expect(run("authority", json(other))).rejects.toThrow(/downgrade/);
  expect(await run("audit", "25")).toMatchObject({ version: 25 });
  expect(await run("audit", "26")).toMatchObject({ version: 26 });
});

it("replays an expired schema 1 journal and exports the next signed change months later with the original key", async () => {
  const start = Date.parse("2026-12-01T00:00:00Z"), day = 86400000;
  const date = n => new Date(start + n * day).toISOString();
  const first = { schema: 1, authority, version: 25, issuedAt: date(0), refreshAfter: date(1),
    expiresAt: date(7), issuers: [] };
  const jws = await new CompactSign(Buffer.from(JSON.stringify(first)))
    .setProtectedHeader({ alg: "ML-DSA-65", typ: "qred-issuer-registry+jws", kid: pin.kid })
    .sign(createPrivateKey(readFileSync(key)));
  const event = { previous: (await run("audit")).head, at: first.issuedAt, actor: "operator", action: "sign", jws };
  const hash = createHash("sha256").update(JSON.stringify(event)).digest("hex");
  writeFileSync(join(journal, "0000000002.json"), JSON.stringify({ event, hash }));
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(start + 60 * day);
    expect(await run("audit", "25")).toEqual(first);
    await expect(run("export", path("expired.jws"))).rejects.toThrow(/fresh/);
    await run("add", json(issuer));
    await approve();
    await run("sign", key);
    vi.setSystemTime(start + 365 * day);
    const file = path("next.jws");
    await run("export", file);
    delete issuer.keys[0].state;
    expect(await verify(file)).toEqual({ schema: 3, authority, version: 26, issuedAt: date(60), issuers: [issuer] });
    expect(await run("audit", "25")).toEqual(first);
    vi.setSystemTime(start + 59 * day);
    await expect(run("export", path("future.jws"))).rejects.toThrow(/fresh/);
  } finally {
    vi.useRealTimers();
  }
});

it("publishes four key fields, keeps exclusions terminal across aliases and preserves the previous approval", async () => {
  const first = issuer.keys[0];
  delete first.state;
  const alias = { ...issuer, id: id + ":other", keys: [{ ...first, id: id + ":other#other" }] };
  for (const record of [issuer, alias]) {
    await run("add", json(record));
    await run("approve", record.id, (await run("review", record.id)).digest);
  }
  await run("sign", key);
  await run("update", json({ ...issuer, keys: [{ ...first, expiresAt: first.effectiveAt }] }));
  await approve();
  await run("sign", key);
  await expect(run("update", json(issuer))).rejects.toThrow(/historical/);
  const file = path("excluded.jws");
  await run("export", file);
  const snapshot = await verify(file);
  for (const record of snapshot.issuers) {
    const [entry] = record.keys;
    expect(Object.keys(entry).sort()).toEqual(["effectiveAt", "expiresAt", "id", "publicKeyMultibase"]);
    expect(entry.expiresAt).toBe(entry.effectiveAt);
    expect(entry.publicKeyMultibase).toBe(first.publicKeyMultibase);
  }
  expect((await run("audit", "25")).issuers).toEqual([issuer, alias]);
});

it("migrates schema 2 retirement and revocation without silently extending either key", async () => {
  issuer.keys[0].state = "retired";
  issuer.keys.push({ ...method("compromised"), state: "revoked" });
  await run("add", json(issuer));
  await approve();
  const { head, events } = await run("audit");
  const at = events.at(-1).at;
  const legacy = { schema: 2, authority, version: 25, issuedAt: at, issuers: [issuer] };
  const jws = await new CompactSign(Buffer.from(JSON.stringify(legacy)))
    .setProtectedHeader({ alg: "ML-DSA-65", typ: "qred-issuer-registry+jws", kid: pin.kid })
    .sign(createPrivateKey(readFileSync(key)));
  const event = { previous: head, at, actor: "operator", action: "sign", jws };
  const hash = createHash("sha256").update(JSON.stringify(event)).digest("hex");
  writeFileSync(join(journal, "0000000004.json"), JSON.stringify({ event, hash }));
  await run("sign", key);
  expect(await run("audit", "25")).toEqual(legacy);
  const current = await run("audit", "26");
  const [retired, revoked] = current.issuers[0].keys;
  expect(current.schema).toBe(3);
  expect(retired.expiresAt).toBe(at);
  expect(revoked.expiresAt).toBe(revoked.effectiveAt);
  await run("update", json(current.issuers[0]));
  await approve();
  await expect(run("update", json(issuer))).rejects.toThrow(/historical/);
});

import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { base64url, CompactSign, decodeJwt } from "jose";
import { expect, it } from "vitest";
import { computeKeyId } from "../sealSignature.js";
import trusted from "../trustedAuthorities.json";
import list from "./account-issuers.json";
import { accountIssuer } from "./accountIssuer.js";
import { registryConfig } from "./config.js";
import { authenticateRegistry, freshness, validateConfig, validateSnapshot } from "./protocol.js";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pin = { kid: "board", jwk: publicKey.export({ format: "jwk" }) };
const config = { authority: "fictional", minimumVersion: 2, anchors: [pin] };
const now = Date.parse("2026-12-10T09:00:00Z");
const dates = { effectiveAt: "2026-01-01T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" };
const record = {
  id: "did:web:fictional.gov:records", domain: "fictional.gov", organization: "Example Registrar",
  jurisdiction: "Fictional", ...dates, state: "active", credentialTypes: ["BirthCertificateCredential"],
  keys: [{ id: "did:web:fictional.gov:records#one", state: "active", ...dates,
    publicKeyMultibase: "zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR" }],
};
const sample = { schema: 1, authority: "fictional", version: 2, issuedAt: "2026-12-10T00:00:00Z",
  refreshAfter: "2026-12-11T00:00:00Z", expiresAt: "2026-12-17T00:00:00Z", issuers: [record] };

function sign(payload, header = {}) {
  return new CompactSign(new TextEncoder().encode(payload))
    .setProtectedHeader({ alg: "ES256", typ: "qred-issuer-registry+jws", kid: "board", ...header }).sign(privateKey);
}

it("lists only QRed for native attestations and binds its name to the full independent pin", async () => {
  const key_id = "477eb945edeca1a8";
  const key = trusted[key_id];
  expect(await computeKeyId(key)).toBe(key_id);
  const identity = { id: "https://qred.org", organization: "QRed", domain: "qred.org" };
  expect(list.issuers).toMatchObject([{ ...identity, credentialTypes: ["QRedAccountAttestation"],
    keys: [{ id: key_id, algorithm: "Ed25519", publicKeyBase64Url: key }] }]);
  const metadata = { version: "4", key_id, timestamp: list.issuers[0].effectiveAt };
  expect(accountIssuer(metadata, key)).toEqual(identity);
  expect(accountIssuer({ ...metadata, version: "3" }, key)).toBeNull();
  expect(accountIssuer({ ...metadata, timestamp: "2026-10-22T05:04:27Z" }, key)).toBeNull();
  // A matching short ID or a substitute installation pin must never borrow the organization's name.
  const other = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
  expect(accountIssuer(metadata, other)).toBeNull();
  const issuer = list.issuers[0];
  const entry = issuer.keys[0];
  try {
    entry.publicKeyBase64Url = other;
    expect(accountIssuer(metadata, key)).toBeNull();
    expect(accountIssuer(metadata, other)).toBeNull();
    entry.publicKeyBase64Url = key;
    entry.state = "revoked";
    expect(accountIssuer(metadata, key)).toBeNull();
    entry.state = "active";
    issuer.state = "suspended";
    expect(accountIssuer(metadata, key)).toBeNull();
    issuer.state = "active";
    issuer.credentialTypes.push("BirthCertificateCredential");
    expect(accountIssuer(metadata, key)).toBeNull();
  } finally {
    entry.publicKeyBase64Url = key;
    entry.state = issuer.state = "active";
    issuer.credentialTypes.length = 1;
  }
  expect(() => validateSnapshot({ ...sample, issuers: list.issuers })).toThrow();
});

it("pins only the confirmed QRed authority and authenticates the empty public issuer list", async () => {
  // Replacing both files with a disposable signing pair would pass a signature-only check.
  const bytes = readFileSync(new URL("./registry-public-pin.json", import.meta.url));
  expect(createHash("sha256").update(bytes).digest("hex"))
    .toBe("fe0d282bcf31250c73f9e1e9257ba6348ee1a917f9106b97acc61fbd2fa614df");
  expect(registryConfig).toEqual({ authority: "qred", minimumVersion: 1, anchors: [JSON.parse(bytes)] });
  const token = readFileSync(new URL("../../public/registry/issuers.jws", import.meta.url), "utf8");
  const issuedAt = Date.parse(decodeJwt(token).issuedAt);
  const snapshot = await authenticateRegistry(token, registryConfig, issuedAt);
  expect(snapshot.issuers).toEqual([]);
  expect(freshness(snapshot, issuedAt)).toBe("current");
  expect(freshness(snapshot, Date.parse(snapshot.refreshAfter))).toBe("stale");
  expect(freshness(snapshot, Date.parse(snapshot.expiresAt))).toBe("expired");
});

it("binds the signed bytes to independently installed pins, authority and floor", async () => {
  const text = JSON.stringify(sample), good = await sign(text);
  expect(await authenticateRegistry(good, config, now)).toEqual(sample);
  for (const policy of [null, { ...config, minimumVersion: 3 }, { ...config, authority: "other" }]) {
    await expect(authenticateRegistry(good, policy, now)).rejects.toThrow();
  }
  expect(() => validateConfig({ ...config, anchors: [pin, pin] })).toThrow();
  expect(() => validateConfig({ ...config, anchors: [{ ...pin, jwk: privateKey.export({ format: "jwk" }) }] })).toThrow();
  const [header, , signature] = good.split(".");
  const tampered = base64url.encode(text.replace("active", "revoked"));
  await expect(authenticateRegistry([header, tampered, signature].join("."), config, now)).rejects.toThrow();
  // Even the real signer cannot inject a key or resolver, change profiles or create ambiguous objects.
  for (const changes of [{ kid: "other" }, { typ: "JWT" }, { jwk: pin.jwk }, { jku: "https://attacker.example/" }]) {
    await expect(authenticateRegistry(await sign(text, changes), config, now)).rejects.toThrow();
  }
  await expect(authenticateRegistry(await sign('{"version":1,' + text.slice(1)), config, now)).rejects.toThrow();
  await expect(authenticateRegistry(good + "\n", config, now)).rejects.toThrow();
});

it("authenticates RFC 9964 snapshots with the exact installed ML-DSA-65 authority key", async () => {
  const signer = generateKeyPairSync("ml-dsa-65");
  const anchor = { kid: "board", jwk: signer.publicKey.export({ format: "jwk" }) };
  const policy = { ...config, anchors: [anchor] };
  const payload = new TextEncoder().encode(JSON.stringify(sample));
  const params = { alg: "ML-DSA-65", typ: "qred-issuer-registry+jws", kid: anchor.kid };
  const good = await new CompactSign(payload).setProtectedHeader(params).sign(signer.privateKey);
  expect(await authenticateRegistry(good, policy, now)).toEqual(sample);
  const [header, body, signature] = good.split(".");
  expect(base64url.decode(signature)).toHaveLength(3309);

  // A valid ES256 signature with the same kid must not downgrade a PQ verifier.
  await expect(authenticateRegistry(await sign(JSON.stringify(sample)), policy, now)).rejects.toThrow(/algorithm/);
  await expect(authenticateRegistry(good, config, now)).rejects.toThrow(/algorithm/);
  const another = generateKeyPairSync("ml-dsa-65");
  const forged = await new CompactSign(payload).setProtectedHeader(params).sign(another.privateKey);
  const injected = await new CompactSign(payload).setProtectedHeader({ ...params, jwk: anchor.jwk }).sign(signer.privateKey);
  const changed = base64url.encode(JSON.stringify({ ...sample, version: 3 }));
  for (const invalid of [forged, injected, [header, changed, signature].join("."),
    [header, body, signature.slice(0, -1)].join("."), good + "A", good + "="]) {
    await expect(authenticateRegistry(invalid, policy, now)).rejects.toThrow();
  }
  for (const jwk of [{ ...anchor.jwk, priv: "test" }, { ...anchor.jwk, alg: "ML-DSA-44" },
    { ...anchor.jwk, pub: anchor.jwk.pub.slice(1) }, { ...anchor.jwk, pub: anchor.jwk.pub + "=" }]) {
    expect(() => validateConfig({ ...policy, anchors: [{ ...anchor, jwk }] })).toThrow();
  }
  expect(() => validateConfig({ ...policy, anchors: [anchor, { ...pin, kid: "old" }] })).toThrow(/mixed/);
});

it("gates authorization at each exact boundary, including a local clock before the issue date", async () => {
  const before = Date.parse(sample.issuedAt) - 1;
  await expect(authenticateRegistry(await sign(JSON.stringify(sample)), config, before)).rejects.toThrow();
  expect(freshness(sample, before)).toBe("unavailable");
  expect(freshness(sample, before + 1)).toBe("current");
  expect(freshness(sample, Date.parse(sample.refreshAfter))).toBe("stale");
  expect(freshness(sample, Date.parse(sample.expiresAt))).toBe("expired");
});

it("rejects unsupported policy, ambiguous identities, aliases, unsafe controllers and invalid windows", () => {
  for (const changes of [
    { schema: 2 }, { version: 1.2 }, { version: 0 }, { issuers: [record, record] }, { expiresAt: sample.refreshAfter },
    { expiresAt: "2027-01-11T00:00:00Z" }, { issuedAt: "2026-02-30T00:00:00Z" }, { fallback: true },
  ]) expect(() => validateSnapshot({ ...sample, ...changes })).toThrow();
  const key = record.keys[0];
  for (const changes of [
    { id: "https://fake.example/" }, { id: "https://user@fictional.gov" }, { domain: "other.gov" },
    { organization: "Registrar\u202E" }, { state: "approved" }, { credentialTypes: ["*"] },
    { credentialTypes: [] }, { effectiveAt: dates.expiresAt }, { keys: [] }, { keys: [key, key] },
    { keys: [key, { ...key, id: record.id + "#alias" }] },
    { keys: [{ ...key, id: "did:web:fictional.gov:other#one" }] },
    { keys: [{ ...key, id: "did:key:zUnrelated" }] }, { keys: [{ ...key, publicKeyMultibase: "z" + "1".repeat(48) }] },
    { keys: [{ ...key, state: "expired" }] }, { keys: [{ ...key, effectiveAt: dates.expiresAt }] },
  ]) expect(() => validateSnapshot({ ...sample, issuers: [{ ...record, ...changes }] })).toThrow();
});

it("accepts only ordered key windows without status metadata in schema 3", () => {
  const key = { ...record.keys[0] };
  delete key.state;
  const snapshot = { schema: 3, version: 3, authority: sample.authority, issuedAt: sample.issuedAt,
    issuers: [{ ...record, keys: [key] }] };
  expect(validateSnapshot(snapshot)).toEqual(snapshot);
  const empty = { ...key, expiresAt: key.effectiveAt };
  const withKey = entry => ({ ...snapshot, issuers: [{ ...record, keys: [entry] }] });
  expect(validateSnapshot(withKey(empty))).toEqual(withKey(empty));
  for (const invalid of [{ ...key, state: "active" }, { ...key, reason: "private" },
    { ...key, expiresAt: "2025-12-31T23:59:59Z" }]) expect(() => validateSnapshot(withKey(invalid))).toThrow();
  expect(() => validateSnapshot({ ...snapshot, schema: 2 })).toThrow();
  expect(() => validateSnapshot({ ...snapshot, issuers: [...snapshot.issuers,
    { ...record, id: record.id + ":other", keys: [{ ...empty, id: record.id + ":other#key" }] }],
  })).toThrow(/conflicting key exclusion/);
});

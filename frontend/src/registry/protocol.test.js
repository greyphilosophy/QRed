import { generateKeyPairSync } from "node:crypto";
import { base64url, CompactSign } from "jose";
import { expect, it } from "vitest";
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

it("ships no test anchor, binds the signed bytes to independently installed pins, authority and floor", async () => {
  expect(registryConfig).toBeNull();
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

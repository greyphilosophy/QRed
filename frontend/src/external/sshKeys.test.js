import { Buffer } from "node:buffer";
import { afterEach, expect, it, vi } from "vitest";
import { computeKeyId, createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { generateSigningKeyPair } from "../signingKeys.js";
import { accountKeys, sshPublicKey } from "./sshKeys.js";

const github = { provider: "GitHub", accountId: "github:Example" };
const gitlab = { provider: "GitLab", accountId: "gitlab:Example" };
const header = Buffer.from("0000000b7373682d6564323535313900000020", "hex");
const keyLine = bytes => "ssh-ed25519 " + bytes.toString("base64");
const wire = publicKey => Buffer.concat([header, Buffer.from(publicKey, "base64url")]);

afterEach(() => vi.useRealTimers());

it("exports a public OpenSSH line that both account providers can carry back to the native verifier", async () => {
  const pair = await generateSigningKeyPair();
  const { seals } = await createQRedSeals({ content: "Fictional appointment", ...pair });
  const key = sshPublicKey(pair.publicKey);
  expect(key).toBe(keyLine(wire(pair.publicKey)));
  expect(sshPublicKey(Buffer.from(pair.publicKey, "base64url").toString("base64"))).toBe(key);
  const other = await generateSigningKeyPair();
  for (const plan of [github, gitlab]) {
    const [match] = accountKeys(plan, [{
      id: 23, key: key + "   Office tablet", title: sshPublicKey(other.publicKey),
      ...(plan === gitlab ? { usage_type: "signing", expires_at: null } : {}),
    }]);
    expect(match).toEqual({ id: plan.accountId + "#23", algorithm: "Ed25519", publicKey: pair.publicKey });
    expect(await verifyQRedSeals(seals, match.publicKey)).toMatchObject({
      status: "VALID", key_id: await computeKeyId(pair.publicKey),
    });
    expect((await verifyQRedSeals(seals, other.publicKey)).status).toBe("INVALID");
  }
});

it("uses only signing-enabled GitLab keys and excludes revoked, expired and malformed expiry records", async () => {
  const entry = { id: 1, key: sshPublicKey((await generateSigningKeyPair()).publicKey) };
  vi.useFakeTimers({ now: Date.parse("2026-05-10T00:00:00Z") });
  for (const usage_type of ["signing", "auth_and_signing"]) {
    const current = { ...entry, usage_type, expires_at: "2026-05-11T00:00:00.000Z" };
    expect(accountKeys(gitlab, [current])).toHaveLength(1);
    for (const change of [
      { usage_type: "auth" }, { usage_type: undefined }, { usage_type: ["signing"] },
      { revoked: true }, { revoked_at: "2026-05-01" }, { expires_at: "2026-05-09" },
      { expires_at: "2099-02-31T00:00:00Z" }, { expires_at: "2026-05-10T00:00:00Z" }, { expires_at: "invalid" }, { expires_at: ["2099"] },
    ]) expect(accountKeys(gitlab, [{ ...current, ...change }])).toEqual([]);
  }
  expect(accountKeys(github, [{ ...entry, revoked_at: "2026-05-01" }])).toEqual([]);
});

it("checks the binary algorithm and both SSH field lengths, and rejects low-order points", async () => {
  const { publicKey } = await generateSigningKeyPair();
  const bytes = wire(publicKey);
  const correct = keyLine(bytes);
  const bad = key => () => accountKeys(github, [{ id: 4, key }]);
  // Decoding only the last 32 bytes would also accept wrong types and malformed length fields.
  for (const i of [0, 3, 4, 14, 15, 18]) {
    const changed = Buffer.from(bytes);
    changed[i] ^= 1;
    expect(bad(keyLine(changed))).toThrow();
  }
  for (const invalid of [
    keyLine(bytes.subarray(1)), keyLine(Buffer.concat([bytes, Buffer.alloc(1)])),
    correct + "=", correct + "\n" + correct, correct + " ignored\0", correct.replace(/ .{1}/, " -"),
    keyLine(Buffer.concat([header, Buffer.alloc(32)])), keyLine(Buffer.concat([header, Buffer.alloc(32, 255)])),
  ]) expect(bad(invalid)).toThrow();
  expect(() => sshPublicKey(Buffer.alloc(32).toString("base64url"))).toThrow();
  expect(() => sshPublicKey("QRed-ML-DSA-44-public:" + Buffer.alloc(1312).toString("base64url"))).toThrow();
});

it("ignores unrelated SSH algorithms and never treats a title as a signing key", async () => {
  const key = sshPublicKey((await generateSigningKeyPair()).publicKey);
  const other = { id: 1, key: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQAB", title: key };
  expect(accountKeys(github, [other])).toEqual([]);
  expect(accountKeys(github, [other, { id: 2, key }])).toHaveLength(1);
  expect(() => accountKeys(github, [{ id: 1, title: key }])).toThrow();
});

it("rejects invalid account responses, unbounded lists and ambiguous numeric key IDs", async () => {
  const key = sshPublicKey((await generateSigningKeyPair()).publicKey);
  const entry = { id: 9, key };
  expect(accountKeys(github, [])).toEqual([]);
  for (const value of [
    null, {}, [null], [{ ...entry, key: [key] }], [entry, entry],
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "9"].map(id => [{ id, key }]),
    Array.from({ length: 101 }, (_, i) => ({ id: i + 1, key })),
  ]) expect(() => accountKeys(github, value)).toThrow();
  expect(() => accountKeys({ ...github, provider: "Other" }, [entry])).toThrow();
});

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { signAsync, verifyAsync, getPublicKeyAsync } from "@noble/ed25519";
import { encodeBase64Url, utf8 } from "../byteCodec.js";
import { registryConfig } from "../registry/config.js";
import { authenticateRegistry } from "../registry/protocol.js";
import { environmentReview } from "./evidence.js";
import { releaseBody } from "./registry.js";
import key from "./registry-key.json";
import proof from "./registry-signature.json";

const encode = data => encodeBase64Url(utf8.encode(JSON.stringify(data)));
const time = Date.parse("2026-12-14T09:00:00Z");
const date = offset => new Date(time + offset).toISOString();
const list = { schema: 1, authority: "qred", version: 3, issuedAt: date(-1), refreshAfter: date(1000),
  expiresAt: date(2000), issuers: [] };
const body = encode(list);
const seed = new Uint8Array(32).fill(41);
const verify = vi.fn(verifyAsync);
const sha256 = bytes => new Uint8Array(createHash("sha256").update(bytes).digest());

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  for (const path of ["../registry/config.js", "./module.js", "./registry-key.json", "./registry-signature.json", "./registry.js"]) vi.doUnmock(path);
  vi.resetModules();
});

async function setup(pins = { authority: "qred", minimumVersion: 1 }) {
  vi.doMock("../registry/config.js", () => ({ registryConfig: pins }));
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(time);
  vi.stubGlobal("location", { search: "?crypto=restricted" });
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("localStorage", { getItem: vi.fn(), setItem: vi.fn() });
  vi.doMock("./module.js", () => ({ signAsync, getPublicKeyAsync, verifyAsync: verify, sha256 }));
  return import("./registry.js");
}

it("builds the detached proof over the exact payload of the authenticated standard release", async () => {
  expect(Object.keys(key)).toEqual(["publicKey", "minimumVersion"]);
  expect(Object.keys(proof)).toEqual(["signature"]);
  if (!registryConfig) {
    expect(releaseBody).toBeNull();
    expect(key.publicKey).toBeNull();
    expect(proof.signature).toBeNull();
    return;
  }
  const token = readFileSync(new URL("../../public/registry/issuers.jws", import.meta.url), "utf8");
  expect(releaseBody).toBe(token.split(".")[1]);
  const standard = await authenticateRegistry(token, registryConfig, Date.parse("9999-12-31"));
  if (key.publicKey === null && proof.signature === null) return;
  const { authenticateRelease } = await setup(registryConfig);
  const result = await authenticateRelease(releaseBody, key, proof.signature, Date.parse(standard.issuedAt));
  expect(result.list).toEqual(standard);
});

it("signs and authenticates independently, rejects substitutions and never elevates a stale release", async () => {
  const { authenticateRelease, reviewRelease, signRelease } = await setup();
  const { pin, proof } = await signRelease(body, encodeBase64Url(seed));
  const { signature } = proof;
  const reviewed = await reviewRelease(body);
  expect(reviewed.list).toEqual(list);
  const header = { alg: "Ed25519", typ: "qred-issuer-registry+jws", kid: pin.publicKey };
  expect(signature).toBe(encodeBase64Url(await signAsync(utf8.encode(encode(header) + "." + body), seed)));
  expect(verify).toHaveBeenCalledOnce();
  await expect(authenticateRelease(body, pin, signature)).resolves.toEqual(reviewed);
  await expect(authenticateRelease(body, pin, signature, time - 2)).rejects.toThrow(/future/);
  await expect(authenticateRelease(body, pin, signature, time + 2000)).rejects.toThrow(/Expired/);
  await expect(authenticateRelease(body, { ...pin, minimumVersion: 4 }, signature)).rejects.toThrow(/version/);
  await expect(authenticateRelease(body, { ...pin, publicKey: encodeBase64Url(await getPublicKeyAsync(new Uint8Array(32))) }, signature)).rejects.toThrow();
  await expect(authenticateRelease(encode({ ...list, version: 4 }), pin, signature)).rejects.toThrow(/signature/);
  await expect(authenticateRelease(encode({ ...list, authority: "other" }), pin, signature)).rejects.toThrow(/authority/);
  await expect(authenticateRelease(body + "=", pin, signature)).rejects.toThrow();
  await expect(authenticateRelease(body, pin, signature + "=")).rejects.toThrow();
  const alternate = encode({ ...header, alg: "ML-DSA-65" });
  const wrong = encodeBase64Url(await signAsync(utf8.encode(alternate + "." + body), seed));
  await expect(authenticateRelease(body, pin, wrong)).rejects.toThrow(/signature/);
  expect(fetch).not.toHaveBeenCalled();
});

const releases = ["valid", "invalid", "absent"].flatMap(state => ["restricted", "verify"].map(profile => [state, profile]));
it.each(releases)("isolates the %s release in %s from the online cache", async (state, profile) => {
  const registry = await setup();
  const { pin, proof } = await registry.signRelease(body, encodeBase64Url(seed));
  vi.resetModules();
  vi.stubGlobal("location", { search: "?crypto=" + profile });
  vi.doMock("./registry-key.json", () => ({ default: state === "absent" ? { publicKey: null } : pin }));
  vi.doMock("./registry-signature.json", () => ({ default: state === "valid" ? proof : { signature: null } }));
  vi.doMock("./registry.js", () => ({ ...registry, releaseBody: body }));
  const { loadRestrictedRegistry, restrictedRegistryStatus, getRegistrySnapshot, startRegistrySync } = await import("../registry/sync.js");
  startRegistrySync()();
  await loadRestrictedRegistry();
  expect(restrictedRegistryStatus().state).toBe({ valid: "verified", invalid: "rejected", absent: "unprovisioned" }[state]);
  expect(getRegistrySnapshot()).toEqual(state === "valid" ? list : null);
  if (state === "valid") {
    expect(Object.isFrozen(getRegistrySnapshot().issuers)).toBe(true);
    vi.setSystemTime(time + 1000);
    expect(restrictedRegistryStatus().freshness).toBe("stale");
    vi.setSystemTime(time + 2000);
    expect(getRegistrySnapshot()).toBeNull();
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(localStorage.getItem).not.toHaveBeenCalled();
  expect(localStorage.setItem).not.toHaveBeenCalled();
});

it("keeps Table 3 screening and user port claims separate from deployment approval", () => {
  const chrome = "Mozilla/5.0 (Windows NT 10.0) Chrome/150.0.0.0 Safari/537.36";
  const linux = "Mozilla/5.0 (Linux) HeadlessChrome/159.0.0.0";
  const responses = { inventory: true, release: true, build: true, tests: true, keys: true, exact: true, account: "secret" };
  const match = environmentReview(chrome, false, responses).record;
  expect(match).toMatchObject({ basis: "table-3-review", checklistComplete: true, hardwareAttestedByBrowser: false, approvalRequired: true });
  expect(match.operatorChecks).not.toHaveProperty("account");
  expect(environmentReview(linux, false, responses).record).toMatchObject({ basis: "unassessed", candidate: null, checklistComplete: false });
  expect(environmentReview(linux, true, responses).record.checklistComplete).toBe(false);
  const port = environmentReview(linux, true, { ...responses, platform: true, compatibility: true }).record;
  expect(port).toMatchObject({ basis: "user-port-review", checklistComplete: true, portAffirmedByQRed: false, approvalRequired: true });
});

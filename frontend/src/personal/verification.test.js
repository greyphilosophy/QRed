/* @vitest-environment jsdom */
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lookupTarget, nativeVerificationKey } from "../external/nativeKey.js";
import { planNativeLookup } from "../external/providers.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { qrPayloadBytes, sealString } from "../sealFormat.js";
import { generateSigningKeyPair } from "../signingKeys.js";
import { createVerificationSession } from "../verifier/verificationSession.js";
import { rememberKey, rememberedKeyFor } from "./rememberedKeys.js";

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network request"); }));
});
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });
const verify = (seals, key = "", options) => verifyQRedSeals(seals, key, undefined, { rememberedKeyFor, ...options });

it.each(["Ed25519", "ML-DSA-44", "ML-DSA-65"])("verifies repeat %s seals without an identifier and keeps explicit selection authoritative", async algorithm => {
  const pair = await generateSigningKeyPair(algorithm);
  const { seals } = await createQRedSeals({ ...pair, content: "First shipment" });
  expect((await verify(seals)).status).toBe("UNVERIFIED");
  const imported = await verify(seals, pair.publicKey);
  expect(imported[nativeVerificationKey]).toEqual({ publicKey: pair.publicKey, remembered: false });
  expect(rememberKey(imported[nativeVerificationKey].publicKey, "Dispatch office")).toBeUndefined();
  const other = await generateSigningKeyPair(algorithm);
  const next = await createQRedSeals({ ...pair, content: "Different shipment" });
  for (const key of ["", other.publicKey]) {
    const result = await verify(next.seals, key, { defaultKey: true, demoKeyOnly: true });
    expect(result).toMatchObject({ status: "VALID", signature_valid: true, content: "Different shipment" });
    expect(result[nativeVerificationKey]).toEqual({ publicKey: pair.publicKey, remembered: true });
    expect(result.externalSource).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(pair.publicKey);
  }
  expect((await verify(next.seals, other.publicKey)).status).toBe("INVALID");
  const different = await createQRedSeals({ ...other, content: "Different issuer" });
  expect((await verify(different.seals)).status).toBe("UNVERIFIED");
  expect((await verify(different.seals, other.publicKey, { defaultKey: true }))[nativeVerificationKey]).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("does not authenticate a copied ID or a forged page under a remembered public key", async () => {
  const pair = await generateSigningKeyPair();
  const original = await createQRedSeals({ ...pair, content: "Year 1987", encodingStrategy: "plaintext" });
  rememberKey(pair.publicKey, "Registry");
  const other = await createQRedSeals({ ...await generateSigningKeyPair(), content: "Year 1982", encodingStrategy: "plaintext" });
  for (const source of [original, other]) {
    const bytes = qrPayloadBytes(source.seals[0]);
    bytes.set(qrPayloadBytes(original.seals[0]).subarray(13, 21), 13);
    bytes[bytes.length - 1] = 50;
    const result = await verify([sealString(bytes)]);
    expect(result).toMatchObject({ status: "INVALID", key_id: original.key_id, signature_valid: false });
    expect(result[nativeVerificationKey]).toBeUndefined();
  }
});

it("keeps a saved match distinct from an opt-in recheck of the full key at the signed destination", async () => {
  const pair = await generateSigningKeyPair();
  const identifier = "github:ParcelOffice";
  const { seals } = await createQRedSeals({ ...pair, content: "Rate 4", issuerDid: identifier });
  rememberKey(pair.publicKey, "Dispatch");
  const check = createVerificationSession();
  check.add(seals);
  const results = await check.verify("", verify);
  expect(lookupTarget(results)).toBeNull();
  const { plan } = lookupTarget(results, { recheck: true });
  const source = { id: identifier + "#1", publicKey: pair.publicKey, algorithm: "Ed25519" };
  const apply = (key, address = plan) => check.useExternalKey(results, [key], address, new AbortController().signal,
    { hasSource: () => false });
  expect(await apply(source, planNativeLookup("github:Other"))).toBe(false);
  expect(await apply({ ...source, publicKey: (await generateSigningKeyPair()).publicKey })).toBe(false);
  expect(check.getSnapshot().results).toBe(results);
  expect(await apply(source)).toBe(true);
  const [verified] = check.getSnapshot().results;
  expect(verified.externalSource).toMatchObject({ provider: "GitHub", account: "ParcelOffice" });
  expect(verified[nativeVerificationKey]).toEqual({ publicKey: pair.publicKey, remembered: false });
});

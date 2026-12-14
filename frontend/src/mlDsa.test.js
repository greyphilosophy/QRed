import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { generateSigningKeyPair, deriveSigningPublicKey, withLocalSigner } from "./signingKeys.js";
import { createQRedSeals, createSignedRecord } from "./qredSealer.js";
import { verifyQRedSeals } from "./qredVerifier.js";
import { decodeBase64Url } from "./byteCodec.js";
import { registryConfig } from "./registry/config.js";
import { authenticateRegistry } from "./registry/protocol.js";

const registry = readFileSync(new URL("../public/registry/issuers.jws", import.meta.url), "utf8").trim();
const content = "Fictional birth year 2017";
const algorithms = ["ML-DSA-44", "ML-DSA-65"];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(algorithms)("exchanges %s seals and keys in both directions with Web Crypto", async name => {
  const generated = vi.spyOn(crypto.subtle, "generateKey");
  const imported = vi.spyOn(crypto.subtle, "importKey");
  const sign = vi.spyOn(crypto.subtle, "sign");
  const verify = vi.spyOn(crypto.subtle, "verify");

  const native = await generateSigningKeyPair(name);
  const record = await createQRedSeals({ ...native, content });
  expect(generated).toHaveBeenCalledWith(name, true, ["sign", "verify"]);
  expect(imported).toHaveBeenCalledOnce();
  const [format, seed, algorithm, extractable, usages] = imported.mock.calls[0];
  expect([format, algorithm, extractable, usages]).toEqual(["raw-seed", name, false, ["sign"]]);
  expect(seed.every(byte => byte === 0)).toBe(true);
  expect(sign).toHaveBeenCalledOnce();
  expect(sign.mock.calls[0][1].extractable).toBe(false);

  vi.stubGlobal("SubtleCrypto", undefined);
  expect(await deriveSigningPublicKey(native.privateKey)).toBe(native.publicKey);
  expect(await verifyQRedSeals(record.seals, native.publicKey)).toMatchObject({ status: "VALID", content });
  const fallback = await generateSigningKeyPair(name);
  const other = await createQRedSeals({ ...fallback, content });
  expect(generated).toHaveBeenCalledOnce();
  expect(sign).toHaveBeenCalledOnce();
  expect(verify).not.toHaveBeenCalled();

  vi.unstubAllGlobals();
  expect(await deriveSigningPublicKey(fallback.privateKey)).toBe(fallback.publicKey);
  expect(await verifyQRedSeals(other.seals, fallback.publicKey)).toMatchObject({ status: "VALID", content });
  expect(verify).toHaveBeenCalledOnce();
  // Recompute even the multipart framing. Only signature verification should catch the changed year.
  const altered = await createSignedRecord({ content: content.replace("2017", "2012"), timestamp: other.timestamp },
    { version: other.version, publicKey: fallback.publicKey, sign: () => decodeBase64Url(JSON.parse(other.payload_json).signature) });
  expect(await verifyQRedSeals(altered.seals, fallback.publicKey)).toMatchObject({ status: "INVALID", signature_valid: false });
  expect(verify).toHaveBeenCalledTimes(2);
});

it("selects verification independently when the browser cannot derive an imported key", async () => {
  const name = "ML-DSA-44";
  const keys = await generateSigningKeyPair(name);
  const supports = SubtleCrypto.supports.bind(SubtleCrypto);
  vi.spyOn(SubtleCrypto, "supports").mockImplementation((op, alg) => op !== "getPublicKey" && supports(op, alg));
  const sign = vi.spyOn(crypto.subtle, "sign");
  const verify = vi.spyOn(crypto.subtle, "verify");
  const record = await createQRedSeals({ ...keys, content });
  expect(sign).not.toHaveBeenCalled();
  expect((await verifyQRedSeals(record.seals, keys.publicKey)).status).toBe("VALID");
  expect(verify).toHaveBeenCalledOnce();
});

// A second implementation could authenticate the original valid bytes after the first rejected them.
it("honors a native rejection or failure without retrying a seal or a registry snapshot", async () => {
  const keys = await generateSigningKeyPair("ML-DSA-65");
  const { seals } = await createQRedSeals({ ...keys, content });
  const verify = vi.spyOn(crypto.subtle, "verify");
  await expect(authenticateRegistry(registry, registryConfig)).resolves.toMatchObject({ authority: "qred" });
  expect(verify).toHaveBeenCalledOnce();
  verify.mockResolvedValue(false);
  expect((await verifyQRedSeals(seals, keys.publicKey)).status).toBe("INVALID");
  await expect(authenticateRegistry(registry, registryConfig)).rejects.toThrow(/signature/);
  verify.mockRejectedValue(new Error("private diagnostic"));
  expect(await verifyQRedSeals(seals, keys.publicKey)).toMatchObject({
    status: "ERROR", signature_valid: false, error_message: "The browser could not complete the ML-DSA operation.",
  });
  await expect(authenticateRegistry(registry, registryConfig)).rejects.toThrow(/browser could not complete/);
  vi.stubGlobal("SubtleCrypto", undefined);
  await expect(authenticateRegistry(registry, registryConfig)).resolves.toMatchObject({ authority: "qred" });
});

it.each(["generateKey", "importKey", "getPublicKey", "exportKey", "sign"])(
  "stops after a native %s exception, even when it reports NotSupportedError", async method => {
    const name = "ML-DSA-44";
    const keys = await generateSigningKeyPair(name);
    vi.spyOn(crypto.subtle, method).mockRejectedValueOnce(new DOMException("sensitive", "NotSupportedError"));
    const attempt = method === "generateKey" ? generateSigningKeyPair(name) : createQRedSeals({ ...keys, content });
    await expect(attempt).rejects.toThrow(/^The browser could not complete the ML-DSA operation\.$/);
  });

it("retires the native signer and clears imported bytes when signing is interrupted", async () => {
  const keys = await generateSigningKeyPair("ML-DSA-65");
  const imported = vi.spyOn(crypto.subtle, "importKey");
  let stale;
  await expect(withLocalSigner(keys, signer => {
    stale = signer.sign;
    throw Error("cancelled");
  })).rejects.toThrow("cancelled");
  expect(imported.mock.calls[0][1].every(byte => byte === 0)).toBe(true);
  await expect(stale(new Uint8Array())).rejects.toThrow("Signing has finished");
});

// Browser capability, a working imported key and even a correctly signed cache are insufficient
// evidence that a deployment uses a validated provider. Unknown policy values must also fail closed.
it.each(["validated-only", "misspelled"])("blocks ML-DSA before either provider runs under %s", async policy => {
  const fixtures = await Promise.all(algorithms.map(async name => {
    const keys = await generateSigningKeyPair(name);
    return { name, keys, record: await createQRedSeals({ ...keys, content }) };
  }));
  vi.stubEnv("VITE_QRED_ML_DSA_POLICY", policy);
  vi.resetModules();
  const strictKeys = await import("./signingKeys.js");
  const { createQRedSeals: seal } = await import("./qredSealer.js");
  const { verifyQRedSeals: verify } = await import("./qredVerifier.js");
  const { authenticateRegistry: authenticate } = await import("./registry/protocol.js");
  const capabilities = vi.spyOn(SubtleCrypto, "supports");
  for (const { name, keys, record } of fixtures) {
    await expect(strictKeys.generateSigningKeyPair(name)).rejects.toThrow(/FIPS 140-3/);
    await expect(strictKeys.deriveSigningPublicKey(keys.privateKey)).rejects.toThrow(/FIPS 140-3/);
    await expect(seal({ ...keys, content })).rejects.toThrow(/FIPS 140-3/);
    expect(await verify(record.seals, keys.publicKey)).toMatchObject({
      status: "ERROR", error_message: expect.stringContaining("FIPS 140-3"), signature_valid: false, metadata_authenticated: false,
    });
  }
  await expect(authenticate(registry, registryConfig)).rejects.toThrow(/FIPS 140-3/);
  expect(capabilities).not.toHaveBeenCalled();
  vi.stubGlobal("SubtleCrypto", undefined);
  await expect(authenticate(registry, registryConfig)).rejects.toThrow(/FIPS 140-3/);
  const classical = await strictKeys.generateSigningKeyPair("Ed25519");
  expect((await verify((await seal({ ...classical, content })).seals, classical.publicKey)).status).toBe("VALID");
});

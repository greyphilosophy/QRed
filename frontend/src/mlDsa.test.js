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
  const classical = await generateSigningKeyPair("Ed25519");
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
  await expect(strictKeys.generateSigningKeyPair("Ed25519")).rejects.toThrow(/existing private key/);
  await expect(strictKeys.generateSigningKeyPair("ML-DSA-65", new Uint8Array(32))).rejects.toThrow(/existing private key/);
  expect((await verify((await seal({ ...classical, content })).seals, classical.publicKey)).status).toBe("VALID");
});

// No second signature may reuse the first request's randomness. A failed
// receipt signature must also stop, even after successfully signing a page.
it.each(algorithms)("requests and clears fresh browser bytes for each bundled %s operation", async name => {
  vi.stubGlobal("SubtleCrypto", undefined);
  const random = vi.spyOn(crypto, "getRandomValues");
  const keys = await generateSigningKeyPair(name);
  const message = new TextEncoder().encode(content);
  await withLocalSigner(keys, async signer => {
    expect(random).toHaveBeenCalledOnce();
    const signature = await signer.sign(message);
    expect(random).toHaveBeenCalledTimes(2);
    expect(await signer.sign(message)).not.toEqual(signature);
    expect(random).toHaveBeenCalledTimes(3);
    random.mockImplementationOnce(bytes => {
      bytes.fill(13);
      throw Error("private provider diagnostic");
    });
    await expect(signer.sign(message)).rejects.toThrow(/Secure randomness is unavailable/);
    expect(random).toHaveBeenCalledTimes(4);
  });
  const buffers = random.mock.calls.map(([bytes]) => bytes);
  expect(new Set(buffers).size).toBe(4);
  for (const bytes of buffers) expect(bytes).toEqual(new Uint8Array(32));
});

it.each(["missing", "unavailable", "a different buffer", "unchanged"])(
  "rejects bundled generation and signing when the source is %s, but verifies without it", async fault => {
    vi.stubGlobal("SubtleCrypto", undefined);
    const name = "ML-DSA-65";
    const keys = await generateSigningKeyPair(name);
    const { seals } = await createQRedSeals({ ...keys, content });
    const random = vi.fn(bytes => {
      if (fault === "unavailable") throw new Error("private provider diagnostic");
      if (fault === "a different buffer") return new Uint8Array(bytes.length).fill(5);
      return bytes;
    });
    vi.stubGlobal("crypto", { subtle: crypto.subtle, getRandomValues: fault === "missing" ? undefined : random });
    await expect(generateSigningKeyPair(name)).rejects.toThrow(/Secure (key generation|randomness) is unavailable/);
    await expect(createQRedSeals({ ...keys, content })).rejects.toThrow(/Secure randomness is unavailable/);
    random.mockClear();
    expect(await deriveSigningPublicKey(keys.privateKey)).toBe(keys.publicKey);
    expect(await verifyQRedSeals(seals, keys.publicKey)).toMatchObject({ status: "VALID", content });
    await expect(authenticateRegistry(registry, registryConfig)).resolves.toMatchObject({ authority: "qred" });
    expect(random).not.toHaveBeenCalled();
  });

// An issuer-only installation cannot mint replacement identities through the
// standard generator, optional movement path or account signing.
it.each(["import-only", "unknown"])("enforces %s before randomness or account requests", async policy => {
  const fixtures = await Promise.all(["Ed25519", ...algorithms].map(name => generateSigningKeyPair(name)));
  vi.stubEnv("VITE_QRED_KEY_POLICY", policy);
  vi.resetModules();
  const keys = await import("./signingKeys.js");
  const { generateMlDsaKeys } = await import("./mlDsa.js");
  const { keygenAsync } = await import("./localCrypto.js");
  const { createQRedSeals: seal } = await import("./qredSealer.js");
  const { prepareAccountSignIn, accountSealingAvailable } = await import("./accountSealing.js");
  const random = vi.spyOn(crypto, "getRandomValues");
  const generate = vi.spyOn(crypto.subtle, "generateKey");
  for (const name of ["Ed25519", ...algorithms]) {
    for (const mask of [undefined, new Uint8Array(32).fill(1)]) {
      await expect(keys.generateSigningKeyPair(name, mask)).rejects.toThrow(/existing private key/);
    }
  }
  await expect(keygenAsync()).rejects.toThrow(/existing private key/);
  await expect(generateMlDsaKeys("ML-DSA-65")).rejects.toThrow(/existing private key/);
  expect(random).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  const fetchImpl = vi.fn();
  expect(accountSealingAvailable).toBe(false);
  await expect(prepareAccountSignIn([{}])("google", { fetchImpl })).rejects.toThrow(/Account sealing is unavailable/);
  expect(fetchImpl).not.toHaveBeenCalled();
  for (const pair of fixtures) {
    expect(await keys.deriveSigningPublicKey(pair.privateKey)).toBe(pair.publicKey);
    expect((await verifyQRedSeals((await seal({ ...pair, content })).seals, pair.publicKey)).status).toBe("VALID");
  }
});

it.each(["Ed25519", ...algorithms])("combines optional input with one fresh %s seed and refuses a failed source", async name => {
  const mask = new Uint8Array(32).fill(0x65);
  const random = vi.spyOn(crypto, "getRandomValues").mockImplementation(bytes => bytes.fill(0x34));
  const pair = await generateSigningKeyPair(name, mask);
  expect(random).toHaveBeenCalledOnce();
  expect(random.mock.calls[0][0]).toEqual(new Uint8Array(32));
  expect(decodeBase64Url(pair.privateKey.split(":").pop())).toEqual(new Uint8Array(32).fill(0x51));
  expect(await deriveSigningPublicKey(pair.privateKey)).toBe(pair.publicKey);
  await expect(generateSigningKeyPair(name, mask.subarray(0, 31))).rejects.toThrow(/input/);
  random.mockImplementationOnce(bytes => bytes);
  await expect(generateSigningKeyPair(name, mask)).rejects.toThrow(/Secure randomness/);
  random.mockImplementationOnce(() => { throw Error("private source failure"); });
  await expect(generateSigningKeyPair(name, mask)).rejects.toThrow(/Secure randomness/);
  random.mockImplementationOnce(bytes => bytes.fill(0x65));
  await expect(generateSigningKeyPair(name, mask)).rejects.toThrow(/Secure randomness/);
});

it("rejects an untouched Ed25519 seed even without extra input", async () => {
  vi.spyOn(crypto, "getRandomValues").mockImplementation(bytes => bytes);
  await expect(generateSigningKeyPair()).rejects.toThrow(/Secure randomness/);
});

it("keeps account callbacks out of both PDF entry points in an import-only build", async () => {
  vi.stubEnv("VITE_QRED_KEY_POLICY", "import-only");
  vi.resetModules();
  const pdf = await import("./pdfClientSeal.js");
  const callback = vi.fn();
  await expect(pdf.prepareAccountPdfSeal({})).rejects.toThrow(/Account sealing is unavailable/);
  await expect(pdf.sealPdfInBrowser({ attestPages: callback, signFinalPdf: callback })).rejects.toThrow(/Account sealing is unavailable/);
  expect(callback).not.toHaveBeenCalled();
});

it("refuses an all-zero seed from a native key export", async () => {
  const original = crypto.subtle.exportKey.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "exportKey").mockImplementation((format, key) =>
    format === "raw-seed" ? Promise.resolve(new ArrayBuffer(32)) : original(format, key));
  await expect(generateSigningKeyPair("ML-DSA-44")).rejects.toThrow(/could not complete/);
});

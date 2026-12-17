import { createPrivateKey, createPublicKey, generateKeyPairSync, verify as verifyNode } from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeSigningKey, deriveSigningPublicKey, generateSigningKeyPair, readSigningKeyFile, readVerificationKeyFile, validateSigningKeyPair, withLocalSigner } from "./signingKeys.js";
import { createQRedSeals } from "./qredSealer.js";
import { verifyQRedSeals } from "./qredVerifier.js";
import { qrPayloadBytes, sealString, decodeTransport } from "./sealFormat.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=";

afterEach(() => vi.unstubAllGlobals());

describe("Ed25519 signing keys", () => {
  it("generates fresh keys whose public bytes match an independent Node crypto derivation", async () => {
    const first = await generateSigningKeyPair();
    const second = await generateSigningKeyPair();
    expect(first.privateKey).not.toBe(second.privateKey);
    expect(first.publicKey).not.toBe(second.publicKey);
    const privateBytes = decodeSigningKey(first.privateKey, "private");
    const publicBytes = decodeSigningKey(first.publicKey, "public");
    const key = createPrivateKey({
      key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), privateBytes]),
      type: "pkcs8", format: "der",
    });
    const derived = createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-32);
    expect(Buffer.from(publicBytes).equals(derived)).toBe(true);
    await expect(validateSigningKeyPair(first)).resolves.toMatchObject({ privateBytes, publicBytes });
  });

  it("accepts existing padded/unpadded Base64 and Base64URL keys with surrounding whitespace", async () => {
    for (const padded of [false, true]) {
      for (const standard of [false, true]) {
        const convert = (key) => {
          let value = padded ? key : key.replace(/=$/, "");
          if (standard) value = value.replace(/-/g, "+").replace(/_/g, "/");
          return ` \n${value}\n `;
        };
        await expect(validateSigningKeyPair({ privateKey: convert(privateKey), publicKey: convert(publicKey) })).resolves.toBeTruthy();
        expect(await deriveSigningPublicKey(convert(privateKey))).toBe(publicKey.replace(/=$/, ""));
      }
    }
  });

  it.each(["", "password", "0".repeat(64), "A".repeat(86), "-----BEGIN PRIVATE KEY-----", "ssh-ed25519 AAAA", "!".repeat(43), "A".repeat(42) + "B", null])("rejects unsupported input with format guidance (%#)", (input) => {
    for (const kind of ["private", "public"]) {
      expect(() => decodeSigningKey(input, kind)).toThrow(/Base64URL- or Base64-encoded 32-byte Ed25519/);
    }
  });

  it.each(["44", "65"])("keeps raw Ed25519 seeds whose Base64URL happens to start with the ML-DSA-%s label", async size => {
    const seed = `QRed-ML-DSA-${size}-`.padEnd(43, "A");
    expect(decodeSigningKey(seed, "private")).toHaveLength(32);
    expect(await deriveSigningPublicKey(seed)).toHaveLength(43);
  });

  it("fails explicitly when a secure random generator or Web Crypto is unavailable", async () => {
    vi.stubGlobal("crypto", undefined);
    await expect(generateSigningKeyPair()).rejects.toThrow(/HTTPS.*Web Crypto/);
  });
});

it.each(["Ed25519", "ML-DSA-44", "ML-DSA-65"])("retires the %s signing operation when its callback settles", async algorithm => {
  const key = algorithm === "Ed25519" ? privateKey : `QRed-${algorithm}-private:${privateKey.slice(0, -1)}`;
  // Zeroed bytes are still a usable Ed25519 seed. A stale callback must reject
  // rather than quietly signing another record as a different identity.
  const sign = await withLocalSigner({ privateKey: key }, signer => signer.sign);
  await expect(sign(new Uint8Array([1]))).rejects.toThrow(/Signing has finished/);
});

describe("P-256 signing keys", () => {
  const pem = (pair, kind, extra) => new File([pair[kind + "Key"].export({
    type: kind === "private" ? "pkcs8" : "spki", format: "pem", ...extra,
  })], "local.pem");

  it("uses an external PKCS#8 pair and produces independently verifiable canonical signatures", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const priv = pem(pair, "private"), pub = pem(pair, "public");
    const privateKey = await readSigningKeyFile(priv, "private");
    const { publicKey, derivedFromPrivateKey } = await readVerificationKeyFile(pub);
    await expect(readSigningKeyFile(new File([priv], "issuer.key"), "private")).resolves.toBe(privateKey);
    await expect(readSigningKeyFile(new File([pub], "issuer.pub"), "public")).resolves.toBe(publicKey);
    expect(derivedFromPrivateKey).toBe(false);
    expect(await deriveSigningPublicKey(privateKey)).toBe(publicKey);
    const keys = { publicKey, privateKey };
    const content = "Sample P-256 invoice";
    const { seals } = await createQRedSeals({ ...keys, content, encodingStrategy: "plaintext" });
    expect(seals[0]).toContain("#QREDA:");
    const bytes = qrPayloadBytes(seals[0]);
    const { signature } = decodeTransport(bytes);
    const msg = Buffer.concat([Buffer.from("QRed signed document vA\0"), bytes.slice(4, 21), Buffer.from(content)]);
    const opt = { key: pair.publicKey, dsaEncoding: "ieee-p1363" };
    expect(verifyNode("sha256", msg, opt, signature)).toBe(true);
    expect(await verifyQRedSeals(seals, publicKey)).toMatchObject({ status: "VALID", algorithm: "ECDSA-P256", content });
    const { r, s } = p256.Signature.fromBytes(signature);
    const alternate = new p256.Signature(r, p256.Point.Fn.ORDER - s);
    expect(alternate.hasHighS()).toBe(true);
    expect(verifyNode("sha256", msg, opt, alternate.toBytes())).toBe(true);
    bytes.set(alternate.toBytes(), 21);
    expect((await verifyQRedSeals([sealString(bytes)], publicKey)).status).toBe("INVALID");
    const other = await generateSigningKeyPair("ECDSA-P256");
    expect((await verifyQRedSeals(seals, other.publicKey)).status).toBe("INVALID");
    await expect(validateSigningKeyPair({ privateKey, publicKey: other.publicKey })).rejects.toThrow(/does not match/);
    await expect(createQRedSeals({ ...keys, content, issuerDid: "did:web:example.org" })).rejects.toThrow(/identifier/);
    await expect(readVerificationKeyFile(priv)).rejects.toThrow(/SPKI/);
    await expect(readSigningKeyFile(pub, "private")).rejects.toThrow(/PKCS/);
  });

  it("rejects encrypted, multiple, mislabeled, off-curve and non-P-256 key files", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const other = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    const encrypted = pem(pair, "private", { cipher: "aes-256-cbc", passphrase: "fictional" });
    const pub = pem(pair, "public");
    await expect(readSigningKeyFile(encrypted, "private")).rejects.toThrow(/unencrypted/);
    await expect(readSigningKeyFile(pem(other, "private"), "private")).rejects.toThrow(/P-256/);
    await expect(readVerificationKeyFile(pem(other, "public"))).rejects.toThrow(/P-256/);
    await expect(readVerificationKeyFile(new File([pub, pub], "both.pem"))).rejects.toThrow(/SPKI/);
    await expect(readVerificationKeyFile(new File([pub], "qred-ed25519-public-key.txt"))).rejects.toThrow(/algorithm/);
    const invalidPoint = "QRed-ECDSA-P256-public:" + Buffer.concat([Buffer.of(4), Buffer.alloc(64)]).toString("base64url");
    await expect(readVerificationKeyFile(new File([invalidPoint], "public.txt"))).rejects.toThrow(/P-256/);
    const bad = pair.publicKey.export({ type: "spki", format: "der" });
    bad.fill(0, bad.length - 64);
    const invalid = "-----BEGIN PUBLIC KEY-----\n" + bad.toString("base64") + "\n-----END PUBLIC KEY-----";
    await expect(readVerificationKeyFile(new File([invalid], "bad.pem"))).rejects.toThrow(/SPKI/);
  });

  it.each(["private", "public"])("rejects two DER objects hidden in one %s PEM block", async kind => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const der = pair[kind + "Key"].export({ type: kind === "private" ? "pkcs8" : "spki", format: "der" });
    const label = kind.toUpperCase() + " KEY";
    const input = `-----BEGIN ${label}-----\n${Buffer.concat([der, der]).toString("base64")}\n-----END ${label}-----`;
    await expect(readSigningKeyFile(new File([input], "two.pem"), kind)).rejects.toThrow(/P-256/);
  });

  it("preserves P-256 framing through single and multipart scans", async () => {
    const keys = await generateSigningKeyPair("ECDSA-P256", new Uint8Array(32).fill(42));
    for (const count of [2868, 2869]) {
      const content = "X".repeat(count);
      const { seals } = await createQRedSeals({ ...keys, content, encodingStrategy: "plaintext" });
      expect(seals).toHaveLength(count === 2868 ? 1 : 2);
      expect((await verifyQRedSeals(seals, keys.publicKey)).content).toEqual(content);
    }
  });
});

describe("saved key files", () => {
  it.each(["private", "public"])("opens saved %s keys and normalizes supported text encodings", async (kind) => {
    const key = kind === "private" ? privateKey : publicKey;
    for (const text of [key, key.replace(/=$/, ""), key.replace(/-/g, "+").replace(/_/g, "/")]) {
      const file = new File([`\uFEFF \r\n${text}\r\n`], `qred-ed25519-${kind}-key.txt`);
      await expect(readSigningKeyFile(file, kind)).resolves.toBe(key.replace(/=$/, ""));
    }
  });

  // Raw public keys and private seeds have the same encoding. Recognize
  // export names (including browser duplicate suffixes) to catch a wrong-file mix-up.
  it.each(["private", "public"])("rejects the opposite QRed export in the %s picker", async (kind) => {
    const opposite = kind === "private" ? "public" : "private";
    for (const suffix of ["", " (1)"]) {
      const file = new File([privateKey], `qred-ed25519-${opposite}-key${suffix}.txt`);
      await expect(readSigningKeyFile(file, kind)).rejects.toThrow(`Choose a ${kind} key file instead`);
    }
  });

  it("does not treat a malformed binary Falcon file as a text Ed25519 key", async () => {
    await expect(readSigningKeyFile(new File([privateKey], "issuer.sk"), "private")).rejects.toThrow(/Falcon/);
    await expect(readVerificationKeyFile(new File([publicKey], "issuer.pk"))).rejects.toThrow(/Falcon/);
    await expect(readSigningKeyFile(new File([privateKey], "issuer.pem"), "private")).rejects.toThrow(/P-256/);
  });

  // Reject large selections before reading them into memory.
  it("rejects oversized selections without reading them", async () => {
    const file = new File(["x".repeat(4097)], "document.txt");
    const read = vi.spyOn(file, "text");
    await expect(readSigningKeyFile(file, "private")).rejects.toThrow(/4 KB or less/);
    expect(read).not.toHaveBeenCalled();
  });

  it("reports unreadable and malformed files without echoing their contents", async () => {
    await expect(readSigningKeyFile({ size: 44, text: () => Promise.reject(new Error("reader failed")) }, "private")).rejects.toThrow(/Could not read the key file/);
    const file = new File(["not a key; confidential text"], "key.txt");
    await expect(readSigningKeyFile(file, "public")).rejects.toThrow(/Base64URL- or Base64-encoded/);
    await expect(readSigningKeyFile(file, "public")).rejects.not.toThrow(/confidential/);
  });
});

describe("verification key files", () => {
  it.each([
    ["qred-ed25519-private-key.txt", privateKey],
    ["qred-ed25519-private-key (1).txt", privateKey.replace(/=$/, "")],
    ["QRED-ED25519-PRIVATE-KEY(2).TXT", privateKey.replace(/-/g, "+").replace(/_/g, "/")],
  ])("derives only the public key from the recognized private export %s", async (name, text) => {
    const file = new File([`\uFEFF \r\n${text}\r\n`], name);
    await expect(readVerificationKeyFile(file)).resolves.toEqual({
      publicKey: publicKey.replace(/=$/, ""), derivedFromPrivateKey: true,
    });
  });

  it.each(["qred-ed25519-public-key.txt", "issuer.txt", "qred-ed25519-private-key.txt.backup"])(
    "keeps the public interpretation of %s even when its bytes are also a valid private seed", async (name) => {
      const file = new File([privateKey], name);
      await expect(readVerificationKeyFile(file)).resolves.toEqual({
        publicKey: privateKey.replace(/=$/, ""), derivedFromPrivateKey: false,
      });
    });

  it("verifies the same real seal with either export and still rejects altered seal contents", async () => {
    const keys = await generateSigningKeyPair();
    const { seals } = await createQRedSeals({ content: "Verified with either key file.", ...keys, encodingStrategy: "plaintext" });
    const expected = await verifyQRedSeals(seals, keys.publicKey);
    expect(expected).toMatchObject({ status: "VALID", signature_valid: true });
    const altered = qrPayloadBytes(seals[0]);
    altered[altered.length - 1] ^= 1;
    for (const kind of ["private", "public"]) {
      const file = new File([keys[`${kind}Key`]], `qred-ed25519-${kind}-key.txt`);
      const loaded = await readVerificationKeyFile(file);
      expect(loaded.publicKey).toBe(keys.publicKey);
      expect(await verifyQRedSeals(seals, loaded.publicKey)).toEqual(expected);
      expect(await verifyQRedSeals([sealString(altered)], loaded.publicKey)).toMatchObject({ status: "INVALID", signature_valid: false });
    }
  });

  it("rejects a seal when a different recognized private key is imported", async () => {
    const { seals } = await createQRedSeals({ content: "Signed by the original issuer.", privateKey, publicKey });
    const otherKeys = await generateSigningKeyPair();
    const loaded = await readVerificationKeyFile(new File([otherKeys.privateKey], "qred-ed25519-private-key.txt"));
    expect(loaded.derivedFromPrivateKey).toBe(true);
    expect(await verifyQRedSeals(seals, loaded.publicKey)).toMatchObject({ status: "INVALID", signature_valid: false });
  });

  it("rejects forged seals signed with publicly known key bytes treated as a private seed", async () => {
    // A raw public key and private seed have the same encoding. Only a named
    // private export may be interpreted as a seed: trying both interpretations
    // would let an attacker sign with the issuer's publicly known key bytes.
    const { seals } = await createQRedSeals({ content: "Forged issuer document.", privateKey: publicKey });
    const attackerPublicKey = await deriveSigningPublicKey(publicKey);
    expect(await verifyQRedSeals(seals, attackerPublicKey)).toMatchObject({ status: "VALID" });
    for (const name of ["qred-ed25519-public-key.txt", "issuer.txt"]) {
      const loaded = await readVerificationKeyFile(new File([publicKey], name));
      expect(loaded).toEqual({ publicKey: publicKey.replace(/=$/, ""), derivedFromPrivateKey: false });
      expect(await verifyQRedSeals(seals, loaded.publicKey)).toMatchObject({ status: "INVALID", signature_valid: false });
    }
  });

  it("keeps the size limit for private exports and rejects missing files", async () => {
    await expect(readVerificationKeyFile(null)).rejects.toThrow(/Choose a key text file/);
    const file = new File(["x".repeat(4097)], "qred-ed25519-private-key.txt");
    const read = vi.spyOn(file, "text");
    await expect(readVerificationKeyFile(file)).rejects.toThrow(/4 KB or less/);
    expect(read).not.toHaveBeenCalled();
  });

  it("reports malformed or unreadable private files without revealing their contents", async () => {
    const file = new File(["not a key; confidential text"], "qred-ed25519-private-key.txt");
    const error = await readVerificationKeyFile(file).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/Base64URL- or Base64-encoded/);
    expect(error.message).not.toContain("confidential");
    const unreadable = { name: file.name, size: 44, text: () => Promise.reject(new Error("confidential reader failure")) };
    const readError = await readVerificationKeyFile(unreadable).catch(error => error);
    expect(readError).toBeInstanceOf(Error);
    expect(readError.message).toMatch(/Could not read the key file/);
    expect(readError.message).not.toContain("confidential");
  });
});

describe.each([
  ["ML-DSA-44", 1312, "ML-DSA-65"],
  ["ML-DSA-65", 1952, "ML-DSA-44"],
])("%s signing keys", (algorithm, length, otherAlgorithm) => {
  it("imports an independent Node key pair and preserves the labels on both exports", async () => {
    const { priv, pub } = generateKeyPairSync(algorithm.toLowerCase()).privateKey.export({ format: "jwk" });
    const privateKey = `QRed-${algorithm}-private:${priv}`, publicKey = `QRed-${algorithm}-public:${pub}`;
    const seed = new File(["\uFEFF" + privateKey + "\n"], `QRED-${algorithm}-PRIVATE-KEY (2).TXT`);
    expect(await readSigningKeyFile(seed, "private")).toBe(privateKey);
    expect(await deriveSigningPublicKey(privateKey)).toBe(publicKey);
    expect(await readVerificationKeyFile(seed)).toEqual({ publicKey, derivedFromPrivateKey: true });
    expect(await readVerificationKeyFile(new File([publicKey], "issuer.txt"))).toEqual({ publicKey, derivedFromPrivateKey: false });
    expect(decodeSigningKey(publicKey, "public")).toHaveLength(length);
    expect(decodeSigningKey(privateKey, "private")).toHaveLength(32);
  });

  it("keeps the algorithm and role bound to the key even for renamed files", async () => {
    const pair = await generateSigningKeyPair(algorithm);
    const other = await generateSigningKeyPair(algorithm);
    expect(pair.privateKey).not.toBe(other.privateKey);
    await expect(generateSigningKeyPair("ML-KEM")).rejects.toThrow(/Unsupported/);
    for (const wrong of [other.publicKey, publicKey, (await generateSigningKeyPair(otherAlgorithm)).publicKey]) {
      await expect(validateSigningKeyPair({ ...pair, publicKey: wrong })).rejects.toThrow(/does not match/);
    }
    await expect(validateSigningKeyPair({ ...pair, privateKey })).rejects.toThrow(/does not match/);
    await expect(readSigningKeyFile(new File([pair.publicKey], "issuer.txt"), "private")).rejects.toThrow(/private/);
    await expect(readVerificationKeyFile(new File([pair.privateKey], "issuer.txt"))).rejects.toThrow(/public/);
    // A stripped ML-DSA seed is the same length as an Ed25519 seed.
    const stripped = pair.privateKey.split(":")[1];
    const wrongName = `qred-${algorithm.toLowerCase()}-private-key.txt`;
    const switched = pair.privateKey.replace(algorithm, otherAlgorithm);
    await expect(readSigningKeyFile(new File([switched], wrongName), "private")).rejects.toThrow(/algorithm/);
    await expect(readSigningKeyFile(new File([stripped], wrongName), "private")).rejects.toThrow(/algorithm/);
    await expect(readVerificationKeyFile(new File([pair.publicKey], "qred-ed25519-public-key.txt"))).rejects.toThrow(/algorithm/);
    for (const invalid of [pair.publicKey + "=", pair.publicKey.slice(0, -1), pair.publicKey.split(":")[1],
      pair.publicKey.replace(algorithm, otherAlgorithm), pair.publicKey.slice(0, -1) + "B"]) {
      expect(() => decodeSigningKey(invalid, "public")).toThrow();
    }
  });
});

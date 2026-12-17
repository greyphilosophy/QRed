import { falcon512padded, falcon1024padded } from "@noble/post-quantum/falcon.js";
import { Buffer } from "node:buffer";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createDocumentBundle } from "./documentBundle.js";
import { documentMerkleRoot } from "./documentRoot.js";
import { FALCON_MRM_1024, FALCON_MRM_512 } from "./signatureProfile.js";
import { referenceRecovery } from "./testSupport/falconReference.js";
import { decodeSigningKey, generateSigningKeyPair, readSigningKeyFile, readVerificationKeyFile, withLocalSigner } from "./signingKeys.js";
import { createSignedRecord } from "./qredSealer.js";
import { decodeSeal, verifyQRedSeals } from "./qredVerifier.js";
import { qredPayloadFromScanResult } from "./qr/qrPayload.js";
import { createQRedQrSymbol } from "./qredQr.js";
import { evidenceBodyBudget } from "./sealBudget.js";
import { concatenate, decodeTransport, encodeEnvelope, qrPayloadBytes, sealSignatureMessage, sealString, utf8 } from "./sealFormat.js";
import { recoverMrm } from "./falconMrm.js";

let keys, rawKey;
const timestamp = "2026-12-17T12:00:00.000Z";
const page = (signer, content, options) => createSignedRecord({ content, timestamp, encodingStrategy: "plaintext", ...options }, signer);
beforeAll(async () => {
  keys = await generateSigningKeyPair(FALCON_MRM_1024, new Uint8Array(32).fill(7));
  rawKey = decodeSigningKey(keys.publicKey, "public");
}, 20000);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

it("recovers all five final 27-bit blocks and fits 2492 bytes in one v9 code", { timeout: 20000 }, async () => {
  const small = await generateSigningKeyPair(FALCON_MRM_512, new Uint8Array(32).fill(6));
  const publicKey = decodeSigningKey(small.publicKey, "public");
  expect(publicKey).toHaveLength(897);
  expect(decodeSigningKey(small.privateKey, "private")).toHaveLength(1281);
  expect(evidenceBodyBudget(10, { version: "9" })).toBe(2492);
  expect(evidenceBodyBudget(10, { version: "9", multiple: true })).toBe(2456);
  await withLocalSigner(small, async signer => {
    expect(signer.version).toBe("9");
    for (const length of [1, 795, 810, 811, 812, 2492, 2493]) {
      const content = "abcd1234".repeat(350).slice(0, length);
      const record = await page(signer, content);
      expect(record.seals).toHaveLength(length > 2492 ? 2 : 1);
      const [seal] = record.seals;
      expect(seal).toContain("#QRED9:");
      expect(qredPayloadFromScanResult({ binaryData: qrPayloadBytes(seal) })).toBe(seal);
      const decoded = decodeSeal(seal);
      if (length > 2492) {
        expect((await verifyQRedSeals([seal], small.publicKey)).status).toBe("INCOMPLETE");
      } else {
        expect(decoded.signature).toHaveLength(1251);
        expect(decoded.data).toHaveLength(Math.max(0, length - 811));
        const m2 = Buffer.concat([Buffer.from("QRed signed document v9\0"), decoded.bytes.subarray(4, 21), decoded.data]);
        expect(referenceRecovery(publicKey, decoded.signature, m2)).toEqual(Buffer.from(content.slice(0, 811)));
        if (length === 2492) {
          expect(createQRedQrSymbol(seal).version).toBe(40);
          expect(decoded.bytes).toHaveLength(2953);
          for (const index of [4, 12, 21, 22, 646, 647, 1271, 1272, 2952]) {
            const bad = decoded.bytes.slice();
            bad[index] ^= 1;
            const result = await verifyQRedSeals([sealString(bad)], small.publicKey);
            expect(result.status).toBe("INVALID");
            expect(result.content).toBeUndefined();
          }
        }
      }
      expect(await verifyQRedSeals([...record.seals].reverse(), small.publicKey)).toMatchObject({
        status: "VALID", algorithm: FALCON_MRM_512, content,
      });
      for (const other of ["", keys.publicKey]) {
        const failure = await verifyQRedSeals(record.seals, other);
        expect(failure.status).toBe(other ? "INVALID" : "UNVERIFIED");
        expect(failure.content).toBeUndefined();
      }
    }
    const texts = ["z".repeat(810) + "🐈", "Repeated evidence ".repeat(200).trim()];
    const documentRoot = await documentMerkleRoot(texts);
    const records = [];
    for (const [i, content] of texts.entries()) {
      records.push(await page(signer, content, { encodingStrategy: i ? "zlib" : "plaintext",
        pageContext: { pageNumber: i + 1, pageCount: 2, documentRoot } }));
    }
    const bundle = await createDocumentBundle(records);
    expect(bundle.encoding).toBe("plaintext");
    const result = await verifyQRedSeals(bundle.seals.reverse(), small.publicKey);
    expect(result.status).toBe("VALID");
    expect(result.pages.map(p => p.content)).toEqual(texts);
    vi.spyOn(crypto, "getRandomValues").mockImplementation(() => { throw new Error("offline"); });
    await expect(page(signer, "No entropy")).rejects.toThrow(/randomness/);
    expect((await verifyQRedSeals(bundle.seals, small.publicKey)).status).toBe("VALID");
  });
});

it.each([[FALCON_MRM_512, falcon512padded], [FALCON_MRM_1024, falcon1024padded]])(
  "imports dedicated binary %s keys with strict role and basis checks", { timeout: 20000 }, async (algorithm, provider) => {
    const pair = provider.keygen();
    const secret = new File([pair.secretKey], "test.sk");
    const pub = new File([pair.publicKey], "test.pk");
    const privateKey = await readSigningKeyFile(secret, "private");
    const { publicKey, derivedFromPrivateKey } = await readVerificationKeyFile(pub);
    expect(derivedFromPrivateKey).toBe(false);
    expect(decodeSigningKey(publicKey, "public")).toEqual(pair.publicKey);
    expect(privateKey.startsWith(`QRed-${algorithm}-private:`)).toBe(true);
    const exported = new File([privateKey], `qred-${algorithm.toLowerCase()}-private-key.txt`);
    expect(await readVerificationKeyFile(exported)).toEqual({ publicKey, derivedFromPrivateKey: true });
    await withLocalSigner({ privateKey, publicKey }, async signer => {
      const r = await page(signer, "Dedicated external signing key");
      expect(await verifyQRedSeals(r.seals, publicKey)).toMatchObject({ status: "VALID", algorithm });
    });
    await expect(readVerificationKeyFile(secret)).rejects.toThrow();
    await expect(readSigningKeyFile(pub, "private")).rejects.toThrow();
    pair.secretKey[pair.secretKey.length - 1] ^= 1;
    await expect(readSigningKeyFile(new File([pair.secretKey], "bad.bin"), "private")).rejects.toThrow(/Invalid/);
    pair.publicKey[1] = 255;
    await expect(readVerificationKeyFile(new File([pair.publicKey], "bad.pub"))).rejects.toThrow(/Invalid/);
    pair.secretKey.fill(0);
  });

it("carries 2086 encoded bytes in a single v40 seal and splits at 2087", { timeout: 20000 }, () =>
  withLocalSigner(keys, async signer => {
    expect(signer.version).toBe("8");
    expect(rawKey).toHaveLength(1793);
    expect(evidenceBodyBudget(12, { version: "8" })).toBe(2086);
    expect(evidenceBodyBudget(12, { version: "8", multiple: true })).toBe(2050);
    for (const length of [1, 1632, 1633, 1634, 2048, 2086, 2087]) {
      const content = "Z".repeat(length);
      const record = await page(signer, content);
      const count = length === 2087 ? 2 : 1;
      expect(record.seals).toHaveLength(count);
      expect(record.payload_bytes).toBe(2500 + Math.max(0, length - 1633) + (count === 2 ? 80 : 0));
      const [seal] = record.seals;
      expect(seal).toContain("#QRED8:");
      const first = decodeSeal(seal);
      if (count === 1) {
        expect(first.signature).toHaveLength(2479);
        expect(first.data).toHaveLength(Math.max(0, length - 1633));
        const m2 = Buffer.concat([Buffer.from("QRed signed document v8\0"), first.bytes.subarray(4, 21), first.data]);
        expect(referenceRecovery(rawKey, first.signature, m2)).toEqual(Buffer.from(content.slice(0, 1633)));
        if (length === 2086) expect(createQRedQrSymbol(seal).version).toBe(40);
      } else {
        expect(first.multipart).toBe(true);
        expect((await verifyQRedSeals([seal], keys.publicKey)).status).toBe("INCOMPLETE");
      }
      const result = await verifyQRedSeals([...record.seals].reverse(), keys.publicKey);
      expect(result).toMatchObject({ content, status: "VALID", signature_valid: true, algorithm: FALCON_MRM_1024 });
    }
  }));

it("binds metadata, both polynomials, compression choice and suffix before disclosing the page", { timeout: 20000 }, () =>
  withLocalSigner(keys, async signer => {
    const content = "Year 2037 ".repeat(180).trim();
    const first = await page(signer, content);
    expect((await page(signer, content)).seals).not.toEqual(first.seals);
    const [seal] = first.seals;
    const missing = await verifyQRedSeals([seal], "");
    expect(missing).toMatchObject({ status: "UNVERIFIED", signature_valid: false });
    expect(missing.content).toBeUndefined();
    const bytes = qrPayloadBytes(seal);
    for (const index of [4, 12, 13, 21, 22, 1260, 1261, 2499, 2500, bytes.length - 1]) {
      const bad = bytes.slice();
      bad[index] ^= 1;
      const rejected = await verifyQRedSeals([sealString(bad)], keys.publicKey);
      expect(rejected.status).toBe("INVALID");
      expect(rejected.content).toBeUndefined();
    }
    const wrong = rawKey.slice();
    wrong[9] ^= 1;
    const sig = decodeSeal(seal).signature;
    const msg = concatenate([utf8.encode("QRed signed document v8\0"), bytes.slice(4, 21), bytes.slice(2500)]);
    expect(recoverMrm(sig, msg, wrong)).toBeNull();
    expect(recoverMrm(sig.slice(1), msg, rawKey)).toBeNull();
    for (const flag of [32, 64, 128]) {
      const bad = bytes.slice();
      bad[4] |= flag;
      expect(() => decodeTransport(bad)).toThrow(/flags/);
    }
    await expect(page(signer, content, { issuerDid: "did:web:example.org" })).rejects.toThrow(/identifier/);
    await expect(readSigningKeyFile(new File([keys.privateKey], "qred-falcon-mrm-1024-private-key.txt"), "public")).rejects.toThrow(/private key file/);
    expect(() => decodeSigningKey(keys.privateKey.slice(keys.privateKey.indexOf(":") + 1), "private")).toThrow();
    expect(() => decodeSigningKey(keys.privateKey.replace("1024", "512"), "private")).toThrow();
  }));

it("keeps ordinary Falcon signatures separate and rejects noncanonical MRM splits", { timeout: 20000 }, async () => {
  const seed = decodeSigningKey(keys.privateKey, "private");
  const { secretKey } = falcon1024padded.keygen(seed);
  const msg = utf8.encode("Sample page");
  try {
    const ordinary = falcon1024padded.sign(msg, secretKey);
    expect(falcon1024padded.verify(ordinary, msg, rawKey)).toBe(true);
    expect(recoverMrm(ordinary, msg, rawKey)).toBeNull();
  } finally {
    secretKey.fill(0);
    seed.fill(0);
  }
  await withLocalSigner(keys, async signer => {
    const metadata = await page(signer, "Sample page");
    for (const [start, tail] of [["", ""], ["Sample", " page"]]) {
      const suffix = utf8.encode(tail);
      const m2 = sealSignatureMessage(metadata, suffix, "plaintext");
      const signature = await signer.sign(m2, utf8.encode(start));
      expect(recoverMrm(signature, m2, rawKey)).toEqual(utf8.encode(start));
      const seal = sealString(encodeEnvelope(metadata, signature, suffix, "plaintext"));
      const result = await verifyQRedSeals([seal], keys.publicKey);
      expect(result.status).toBe("INVALID");
      expect(result.content).toBeUndefined();
    }
  });
});

it("authenticates an encoded prefix across Unicode boundaries and preserves signed compression in seal sheets", { timeout: 20000 }, () =>
  withLocalSigner(keys, async signer => {
    const texts = ["a".repeat(1632) + "🐈", "Lighthouse 2037 ".repeat(310).trim(), "Invoice 2042 ".repeat(200).trim()];
    const documentRoot = await documentMerkleRoot(texts);
    const records = [];
    for (const [i, content] of texts.entries()) {
      const record = await page(signer, content, { encodingStrategy: ["plaintext", "zlib", "gzip"][i],
        pageContext: { pageNumber: i + 1, pageCount: 3, documentRoot } });
      const [seal] = record.seals;
      expect(qredPayloadFromScanResult({ binaryData: qrPayloadBytes(seal) })).toBe(seal);
      expect((await verifyQRedSeals([seal], keys.publicKey)).content).toBe(content);
      records.push(record);
    }
    const bundle = await createDocumentBundle(records);
    expect(bundle.encoding).toBe("plaintext");
    const verified = await verifyQRedSeals(bundle.seals.reverse(), keys.publicKey);
    expect(verified.status).toBe("VALID");
    expect(verified.pages.map(p => p.content)).toEqual(texts);
    expect(verified.pages.map(p => p.document_root)).toEqual(texts.map(() => documentRoot));
    expect((await verifyQRedSeals(bundle.seals, "")).pages.every(p => p.content === undefined)).toBe(true);
    await expect(createDocumentBundle([{ ...records[0], uncompressed_body_bytes: 8388608 }, ...records.slice(1)])).rejects.toThrow(/size/);
  }));

it("stops signing on an entropy failure, while recovery works offline without random bytes", { timeout: 20000 }, () =>
  withLocalSigner(keys, async signer => {
    const content = "Harbor 2037";
    const { seals } = await page(signer, content);
    const spy = vi.spyOn(crypto, "getRandomValues").mockImplementation(() => { throw Error("source unavailable"); });
    expect((await verifyQRedSeals(seals, keys.publicKey)).content).toBe(content);
    expect(spy).not.toHaveBeenCalled();
    await expect(page(signer, content, { encodingStrategy: "automatic" })).rejects.toThrow(/randomness/);
    await expect(generateSigningKeyPair(FALCON_MRM_1024)).rejects.toThrow(/randomness/);
    const random = spy.getMockImplementation();
    spy.mockImplementation(bytes => bytes.length === 48 ? random() : bytes.fill(1));
    await expect(page(signer, content)).rejects.toThrow(/randomness/);
  }));

it.each([["VITE_QRED_ML_DSA_POLICY", "validated-only"], ["VITE_QRED_CRYPTO_PROFILE", "verify"],
  ["VITE_QRED_CRYPTO_PROFILE", "restricted"]])("blocks key use under %s=%s", async (name, value) => {
  vi.stubEnv(name, value);
  vi.resetModules();
  const strict = await import("./signingKeys.js");
  await expect(strict.generateSigningKeyPair("ECDSA-P256")).rejects.toThrow();
  await expect(strict.readSigningKeyFile(new File(["-----BEGIN PRIVATE KEY-----"], "a.pem"), "private")).rejects.toThrow(/unavailable|Verification only/);
  await expect(strict.generateSigningKeyPair(FALCON_MRM_512)).rejects.toThrow();
  await expect(strict.readSigningKeyFile(new File([new Uint8Array(1281)], "x.bin"), "private")).rejects.toThrow();
  await expect(strict.generateSigningKeyPair(FALCON_MRM_1024)).rejects.toThrow();
  await expect(strict.deriveSigningPublicKey(keys.privateKey)).rejects.toThrow();
  await expect(strict.recoverFalconPrefix(new Uint8Array(2479), new Uint8Array(), keys.publicKey)).rejects.toThrow(/unavailable/);
});

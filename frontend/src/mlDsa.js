import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { localEvaluation } from "./localCrypto.js";
import { ML_DSA_44, ML_DSA_65 } from "./signatureProfile.js";

const schemes = new Map([[ML_DSA_44, ml_dsa44], [ML_DSA_65, ml_dsa65]]);
export const mlDsaAlgorithms = Object.freeze([...schemes.keys()]);
export const mlDsaLengths = name => schemes.get(name)?.lengths;

const policy = import.meta.env?.VITE_QRED_ML_DSA_POLICY ?? "auto";
export const mlDsaRestriction = localEvaluation ?
  "Evaluation only. Use fictional PDFs and disposable Ed25519 keys. ML-DSA and account sealing are unavailable. QRed has no FIPS validation." :
  policy === "auto" ? "" :
  "ML-DSA is unavailable. This build requires a FIPS 140-3 validated provider and none is approved for this deployment.";

function webCrypto(name, ...operations) {
  if (mlDsaRestriction) throw new LocalCryptoUnavailable(mlDsaRestriction);
  const subtle = globalThis.crypto?.subtle;
  if (!operations.every(op => typeof subtle?.[op] === "function" &&
      globalThis.SubtleCrypto?.supports?.(op, name) === true)) return null;
  return subtle;
}

async function nativeOperation(operation) {
  try {
    return await operation();
  } catch {
    throw new LocalCryptoUnavailable("The browser could not complete the ML-DSA operation.");
  }
}

function freshRandomBytes(length) {
  const bytes = new Uint8Array(length);
  try {
    if (globalThis.crypto.getRandomValues(bytes) !== bytes || bytes.length !== length ||
        bytes.reduce((bits, byte) => bits | byte, 0) === 0) throw new Error();
    return bytes;
  } catch {
    if (bytes.byteLength) bytes.fill(0);
    throw new LocalCryptoUnavailable("Secure randomness is unavailable. Try again in a supported browser.");
  }
}

export async function generateMlDsaKeys(name) {
  const subtle = webCrypto(name, "generateKey", "exportKey");
  if (subtle) return nativeOperation(async () => {
    const pair = await subtle.generateKey(name, true, ["sign", "verify"]);
    const publicKey = new Uint8Array(await subtle.exportKey("raw-public", pair.publicKey));
    const seed = new Uint8Array(await subtle.exportKey("raw-seed", pair.privateKey));
    return { publicKey, seed };
  });
  const scheme = schemes.get(name);
  const seed = freshRandomBytes(scheme.lengths.seed);
  try {
    const { publicKey, secretKey } = scheme.keygen(seed);
    secretKey.fill(0);
    return { publicKey, seed };
  } catch (error) {
    seed.fill(0);
    throw error;
  }
}

export async function importMlDsaSigner(name, seed) {
  const subtle = webCrypto(name, "importKey", "getPublicKey", "exportKey", "sign");
  if (subtle) return nativeOperation(async () => {
    const key = await subtle.importKey("raw-seed", seed, name, false, ["sign"]);
    const derived = await subtle.getPublicKey(key, ["verify"]);
    return {
      publicKey: new Uint8Array(await subtle.exportKey("raw-public", derived)),
      sign: message => nativeOperation(async () => new Uint8Array(await subtle.sign(name, key, message))),
    };
  });
  const scheme = schemes.get(name);
  const { publicKey, secretKey } = scheme.keygen(seed);
  return {
    publicKey,
    sign(message) {
      const extraEntropy = freshRandomBytes(scheme.lengths.signRand);
      try { return scheme.sign(message, secretKey, { extraEntropy }); }
      finally { extraEntropy.fill(0); }
    },
    dispose: () => secretKey.fill(0),
  };
}

export async function verifyMlDsa(name, signature, message, publicKey) {
  const subtle = webCrypto(name, "importKey", "verify");
  if (subtle) return nativeOperation(async () => {
    const key = await subtle.importKey("raw-public", publicKey, name, false, ["verify"]);
    return subtle.verify(name, key, signature, message);
  });
  return schemes.get(name).verify(signature, message, publicKey);
}

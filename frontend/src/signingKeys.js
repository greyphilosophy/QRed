import { getPublicKeyAsync, keygenAsync, signAsync, verifyAsync } from "@noble/ed25519";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bytesEqual, decodeBase64Url, encodeBase64Url } from "./byteCodec.js";
import { ED25519, isLocalSealVersion, localSealVersion, ML_DSA_44, ML_DSA_65, signatureAlgorithm, signatureBytes } from "./signatureProfile.js";

const mlDsa = new Map([[ML_DSA_44, ml_dsa44], [ML_DSA_65, ml_dsa65]]);

export function signingKeyAlgorithm(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.includes(":")) {
    for (const algorithm of mlDsa.keys()) {
      if (text.startsWith(`QRed-${algorithm}-`)) return algorithm;
    }
  }
  return ED25519;
}

function encodeSigningKey(bytes, kind, algorithm) {
  const prefix = algorithm === ED25519 ? "" : `QRed-${algorithm}-${kind}:`;
  return prefix + encodeBase64Url(bytes);
}

export function decodeSigningKey(value, kind) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  const label = kind === "private" ? "Private key" : "Public key";
  const algorithm = signingKeyAlgorithm(trimmed);
  const scheme = mlDsa.get(algorithm);
  if (scheme) {
    const prefix = `QRed-${algorithm}-${kind}:`;
    const length = kind === "private" ? scheme.lengths.seed : scheme.lengths.publicKey;
    const encoded = trimmed.slice(prefix.length);
    if (trimmed.startsWith(prefix) && encoded.length === Math.ceil(length * 4 / 3) && /^[A-Za-z0-9_-]+$/.test(encoded)) {
      const bytes = decodeBase64Url(encoded);
      if (bytes.length === length && encodeBase64Url(bytes) === encoded) return bytes;
      bytes.fill(0);
    }
    throw new Error(`${label} must be a QRed ${algorithm} ${kind} key with its original label.`);
  }
  const format = kind === "private" ? "32-byte Ed25519 seed" : "32-byte Ed25519 public key";
  const invalid = () => new Error(`${label} must be a Base64URL- or Base64-encoded ${format} or a labeled QRed ML-DSA-44 or ML-DSA-65 ${kind} key.`);
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(trimmed)) throw invalid();
  const bytes = decodeBase64Url(trimmed);
  const normalized = trimmed.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (bytes.length !== 32 || encodeBase64Url(bytes) !== normalized) {
    bytes.fill(0);
    throw invalid();
  }
  return bytes;
}

export function normalizeSigningKey(value, kind) {
  const bytes = decodeSigningKey(value, kind);
  try { return encodeSigningKey(bytes, kind, signingKeyAlgorithm(value)); }
  finally { if (kind === "private") bytes.fill(0); }
}

function exportedSigningKey(file) {
  return /^qred-(ed25519|ml-dsa-44|ml-dsa-65)-(private|public)-key(?: ?\(\d+\))?\.txt$/.exec(file?.name?.toLowerCase());
}

export async function readSigningKeyFile(file, kind) {
  if (!file) throw new Error("Choose a key text file saved by QRed.");
  if (file.size > 4096) throw new Error("Key files must be small text files (4 KB or less) containing one QRed signing key.");
  const exported = exportedSigningKey(file);
  if (exported && exported[2] !== kind) {
    throw new Error(`This is a QRed ${exported[2]} key file. Choose a ${kind} key file instead.`);
  }
  let text;
  try {
    text = await file.text();
  } catch {
    throw new Error("Could not read the key file. Choose it again from your device.");
  }
  if (exported && exported[1] !== signingKeyAlgorithm(text).toLowerCase()) {
    throw new Error("The key algorithm does not match the QRed file name.");
  }
  return normalizeSigningKey(text, kind);
}

export async function readVerificationKeyFile(file) {
  const derivedFromPrivateKey = exportedSigningKey(file)?.[2] === "private";
  const key = await readSigningKeyFile(file, derivedFromPrivateKey ? "private" : "public");
  return {
    publicKey: derivedFromPrivateKey ? await deriveSigningPublicKey(key) : key,
    derivedFromPrivateKey,
  };
}

export async function generateSigningKeyPair(algorithm = ED25519) {
  if (!globalThis.crypto?.getRandomValues || !globalThis.crypto?.subtle) {
    throw new Error("Secure key generation is unavailable. Open QRed over HTTPS (or localhost) in a browser with Web Crypto support.");
  }
  const scheme = mlDsa.get(algorithm);
  if (scheme) {
    const seed = crypto.getRandomValues(new Uint8Array(scheme.lengths.seed));
    try {
      const privateKey = encodeSigningKey(seed, "private", algorithm);
      return { privateKey, publicKey: await deriveSigningPublicKey(privateKey) };
    } finally { seed.fill(0); }
  }
  if (algorithm !== ED25519) throw new Error("Unsupported local signature algorithm");
  const { secretKey, publicKey } = await keygenAsync();
  try { return { privateKey: encodeBase64Url(secretKey), publicKey: encodeBase64Url(publicKey) }; }
  finally { secretKey.fill(0); }
}

export async function withLocalSigner({ privateKey, publicKey }, use) {
  const algorithm = signingKeyAlgorithm(privateKey);
  const scheme = mlDsa.get(algorithm);
  const seed = decodeSigningKey(privateKey, "private");
  let secret;
  try {
    const expanded = scheme?.keygen(seed);
    secret = expanded?.secretKey ?? seed;
    if (scheme) seed.fill(0);
    const derived = expanded?.publicKey ?? await getPublicKeyAsync(seed);
    if (publicKey !== undefined && (signingKeyAlgorithm(publicKey) !== algorithm ||
        !bytesEqual(decodeSigningKey(publicKey, "public"), derived))) {
      throw new Error("The public key does not match the private key. Derive the public key from your private key, or generate a new pair.");
    }
    return await use(Object.freeze({
      publicKey: encodeSigningKey(derived, "public", algorithm),
      version: localSealVersion(algorithm),
      async sign(message) {
        if (!secret) throw new Error("Signing has finished.");
        return scheme ? scheme.sign(message, secret) : signAsync(message, secret);
      },
    }));
  } finally {
    seed.fill(0);
    secret?.fill(0);
    secret = null;
  }
}

export function deriveSigningPublicKey(privateKey) {
  return withLocalSigner({ privateKey }, signer => signer.publicKey);
}

export async function validateSigningKeyPair({ privateKey, publicKey }) {
  const publicBytes = decodeSigningKey(publicKey, "public");
  return withLocalSigner({ privateKey, publicKey }, ({ version }) => ({
    version, publicBytes, privateBytes: decodeSigningKey(privateKey, "private"),
  }));
}

export async function signLocal(message, privateBytes, version) {
  if (!isLocalSealVersion(version)) throw new Error("Unsupported local signature version");
  const privateKey = encodeSigningKey(privateBytes, "private", signatureAlgorithm(version));
  return withLocalSigner({ privateKey }, signer => signer.sign(message));
}

export async function verifySignature(signature, message, publicKey, version, options) {
  const algorithm = signatureAlgorithm(version);
  if (signingKeyAlgorithm(publicKey) !== algorithm || signature.length !== signatureBytes(version)) return false;
  const bytes = decodeSigningKey(publicKey, "public");
  if (algorithm === ED25519) return verifyAsync(signature, message, bytes, options);
  return mlDsa.get(algorithm).verify(signature, message, bytes);
}

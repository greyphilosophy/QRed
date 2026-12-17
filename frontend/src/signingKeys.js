import { getPublicKeyAsync, keygenAsync, localEvaluation, signAsync, verifyAsync } from "./localCrypto.js";
import { freshRandomBytes } from "./keyRandomness.js";
import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { generateMlDsaKeys, importMlDsaSigner, mlDsaAlgorithms, mlDsaLengths, mlDsaRestriction, requireMlDsaProvider, verifyMlDsa } from "./mlDsa.js";
import { bytesEqual, decodeBase64Url, encodeBase64Url } from "./byteCodec.js";
import { ED25519, ECDSA_P256, mrmAlgorithms, mrmProfile, isLocalSealVersion, localSealVersion, signatureAlgorithm, signatureBytes } from "./signatureProfile.js";
import { verificationOnly } from "./restricted/profile.js";

const falconSeedBytes = 48;
const p256Lengths = { seed: 32, publicKey: 65 };

function requireP256() {
  if (localEvaluation || mlDsaRestriction) throw new LocalCryptoUnavailable("Local P-256 sealing is unavailable in this build.");
}

function requireMrm() {
  if (localEvaluation || mlDsaRestriction) {
    throw new LocalCryptoUnavailable("Experimental FALCON-MRM is unavailable in this build.");
  }
}

function requirePrivateOperations() {
  if (verificationOnly) throw new LocalCryptoUnavailable("Verification only. Choose the issuer’s Ed25519 public key.");
}

export function signingKeyAlgorithm(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.includes(":")) {
    for (const algorithm of [...mlDsaAlgorithms, ...mrmAlgorithms, ECDSA_P256]) {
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
  if (kind === "private") requirePrivateOperations();
  const trimmed = typeof value === "string" ? value.trim() : "";
  const label = kind === "private" ? "Private key" : "Public key";
  const algorithm = signingKeyAlgorithm(trimmed);
  if (localEvaluation && !localEvaluation.includes(localSealVersion(algorithm))) {
    throw new LocalCryptoUnavailable("This key type is unavailable in this session.");
  }
  const mrm = mrmProfile(algorithm);
  if (mrm) requireMrm();
  if (algorithm === ECDSA_P256) requireP256();
  const lengths = algorithm === ECDSA_P256 ? p256Lengths : mrm ?? mlDsaLengths(algorithm);
  if (lengths) {
    const prefix = `QRed-${algorithm}-${kind}:`;
    const sizes = kind === "private" ? [lengths.seed, mrm?.secretKey].filter(Boolean) : [lengths.publicKey];
    const encoded = trimmed.slice(prefix.length);
    if (trimmed.startsWith(prefix) && sizes.some(size => encoded.length === Math.ceil(size * 4 / 3)) && /^[A-Za-z0-9_-]+$/.test(encoded)) {
      const bytes = decodeBase64Url(encoded);
      const header = kind === "private" ? 0x50 : 0;
      if (sizes.includes(bytes.length) && encodeBase64Url(bytes) === encoded &&
          (algorithm !== ECDSA_P256 || kind === "private" || bytes[0] === 4) &&
          (!mrm || bytes.length === mrm.seed || bytes[0] === header + mrm.logn)) return bytes;
      bytes.fill(0);
    }
    throw new Error(`${label} must be a QRed ${algorithm} ${kind} key with its original label.`);
  }
  const format = kind === "private" ? "32-byte Ed25519 seed" : "32-byte Ed25519 public key";
  const invalid = () => new Error(localEvaluation
    ? `${label} must be a Base64URL- or Base64-encoded ${format}.`
    : `${label} must be a Base64URL- or Base64-encoded ${format} or a labeled QRed ECDSA-P256, ML-DSA or FALCON-MRM ${kind} key.`);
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
  return /^qred-(ed25519|ecdsa-p256|ml-dsa-44|ml-dsa-65|falcon-mrm-(?:512|1024))-(private|public)-key(?: ?\(\d+\))?\.txt$/.exec(file?.name?.toLowerCase());
}

async function readFalconFile(file, kind, algorithm) {
  requireMrm();
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); }
  catch { throw new Error("Could not read the key file. Choose it again from your device."); }
  try {
    (await import("./falconMrm.js")).validateFalconKey(bytes, kind, algorithm);
    return encodeSigningKey(bytes, kind, algorithm);
  } finally { bytes.fill(0); }
}

export async function readSigningKeyFile(file, kind) {
  if (!file) throw new Error("Choose a key text file, a P-256 PEM file or a binary Falcon key.");
  if (kind === "private" || /(?:^|[^a-z])(?:private|secret|seed)(?:[^a-z]|$)/i.test(file.name)) requirePrivateOperations();
  if (file.size > 4096) throw new Error("Choose a file (4 KB or less) containing one key.");
  const exported = exportedSigningKey(file);
  if (exported && exported[2] !== kind) {
    throw new Error(`This is a QRed ${exported[2]} key file. Choose a ${kind} key file instead.`);
  }
  if (!exported && /\.(?:bin|falcon|key|sk|pk|pub)$/i.test(file.name)) {
    const algorithm = mrmAlgorithms.find(name => file.size === mrmProfile(name)[kind === "private" ? "secretKey" : "publicKey"]);
    if (algorithm) return readFalconFile(file, kind, algorithm);
    if (!/\.(?:key|pub)$/i.test(file.name)) throw new Error(`Choose a binary Falcon ${kind} key with the correct length.`);
  }
  let text;
  try {
    text = await file.text();
  } catch {
    throw new Error("Could not read the key file. Choose it again from your device.");
  }
  if (/\.pem$/i.test(file.name) || text.trimStart().startsWith("-----BEGIN ")) {
    if (exported) throw new Error("The key algorithm does not match the QRed file name.");
    requireP256();
    const bytes = await (await import("./p256Signing.js")).readP256Pem(text, kind);
    try { return encodeSigningKey(bytes, kind, ECDSA_P256); }
    finally { bytes.fill(0); }
  }
  if (exported && exported[1] !== signingKeyAlgorithm(text).toLowerCase()) {
    throw new Error("The key algorithm does not match the QRed file name.");
  }
  const key = normalizeSigningKey(text, kind);
  const algorithm = signingKeyAlgorithm(key);
  if (kind === "public" && algorithm === ECDSA_P256) {
    (await import("./p256Signing.js")).validateP256PublicKey(decodeSigningKey(key, kind));
  }
  if (kind === "public" && mrmProfile(algorithm)) {
    (await import("./falconMrm.js")).validateFalconKey(decodeSigningKey(key, kind), kind, algorithm);
  }
  return key;
}

export async function readVerificationKeyFile(file) {
  const derivedFromPrivateKey = exportedSigningKey(file)?.[2] === "private";
  const key = await readSigningKeyFile(file, derivedFromPrivateKey ? "private" : "public");
  return {
    publicKey: derivedFromPrivateKey ? await deriveSigningPublicKey(key) : key,
    derivedFromPrivateKey,
  };
}

export async function generateSigningKeyPair(algorithm = ED25519, movementDigest) {
  requirePrivateOperations();
  if (!globalThis.crypto?.getRandomValues || !globalThis.crypto?.subtle) {
    throw new Error("Secure key generation is unavailable. Open QRed over HTTPS (or localhost) in a browser with Web Crypto support.");
  }
  localSealVersion(algorithm);
  if (mrmProfile(algorithm)) {
    requireMrm();
    if (movementDigest !== undefined && (!(movementDigest instanceof Uint8Array) || movementDigest.length !== 32)) {
      throw new LocalCryptoUnavailable("Invalid supplemental input.");
    }
    const mask = movementDigest && new Uint8Array(falconSeedBytes);
    if (mask) mask.set(movementDigest);
    let seed;
    try {
      seed = freshRandomBytes(falconSeedBytes, mask);
      const { publicKey, secretKey } = (await import("./falconMrm.js")).generateFalconKeys(seed, algorithm);
      try {
        const material = mrmProfile(algorithm).seed ? seed : secretKey;
        return { privateKey: encodeSigningKey(material, "private", algorithm),
          publicKey: encodeSigningKey(publicKey, "public", algorithm) };
      } finally { secretKey.fill(0); }
    } finally { seed?.fill(0); mask?.fill(0); }
  }
  if (algorithm === ECDSA_P256 || movementDigest !== undefined) {
    if (algorithm === ECDSA_P256) requireP256();
    if (mlDsaLengths(algorithm)) requireMlDsaProvider();
    if (localEvaluation) throw new LocalCryptoUnavailable("Supplemental input is unavailable in this evaluation.");
    const seed = freshRandomBytes(32, movementDigest);
    try {
      const privateKey = encodeSigningKey(seed, "private", algorithm);
      return { privateKey, publicKey: await deriveSigningPublicKey(privateKey) };
    } finally { seed.fill(0); }
  }
  if (mlDsaLengths(algorithm)) {
    const { seed, publicKey } = await generateMlDsaKeys(algorithm);
    try {
      return { privateKey: encodeSigningKey(seed, "private", algorithm),
        publicKey: encodeSigningKey(publicKey, "public", algorithm) };
    } finally { seed.fill(0); }
  }
  const { secretKey, publicKey } = await keygenAsync();
  try { return { privateKey: encodeBase64Url(secretKey), publicKey: encodeBase64Url(publicKey) }; }
  finally { secretKey.fill(0); }
}

export async function withLocalSigner({ privateKey, publicKey }, use) {
  const algorithm = signingKeyAlgorithm(privateKey);
  const seed = decodeSigningKey(privateKey, "private");
  let signer;
  try {
    if (algorithm === ED25519) {
      signer = { publicKey: await getPublicKeyAsync(seed), sign: message => signAsync(message, seed) };
    } else if (algorithm === ECDSA_P256) {
      signer = await (await import("./p256Signing.js")).importP256Signer(seed);
      seed.fill(0);
    } else {
      signer = mrmProfile(algorithm)
        ? (await import("./falconMrm.js")).importMrmSigner(seed, algorithm)
        : await importMlDsaSigner(algorithm, seed);
      seed.fill(0);
    }
    const derived = signer.publicKey;
    if (publicKey !== undefined && (signingKeyAlgorithm(publicKey) !== algorithm ||
        !bytesEqual(decodeSigningKey(publicKey, "public"), derived))) {
      throw new Error("The public key does not match the private key. Derive the public key from your private key, or generate a new pair.");
    }
    return await use(Object.freeze({
      publicKey: encodeSigningKey(derived, "public", algorithm),
      version: localSealVersion(algorithm),
      async sign(message, recoverable) {
        if (!signer) throw new Error("Signing has finished.");
        if (recoverable !== undefined && !mrmProfile(algorithm)) throw new Error("This key cannot sign with recovery");
        return signer.sign(message, recoverable);
      },
    }));
  } finally {
    seed.fill(0);
    signer?.dispose?.();
    signer = null;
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
  requirePrivateOperations();
  if (!isLocalSealVersion(version)) throw new Error("Unsupported local signature version");
  const privateKey = encodeSigningKey(privateBytes, "private", signatureAlgorithm(version));
  return withLocalSigner({ privateKey }, signer => signer.sign(message));
}

export async function recoverFalconPrefix(signature, message, publicKey, version) {
  requireMrm();
  const algorithm = signingKeyAlgorithm(publicKey);
  if (!mrmProfile(algorithm) || localSealVersion(algorithm) !== version) return null;
  const bytes = decodeSigningKey(publicKey, "public");
  return (await import("./falconMrm.js")).recoverMrm(signature, message, bytes, algorithm);
}

export async function verifySignature(signature, message, publicKey, version, options, verifyEd25519 = verifyAsync) {
  if (localEvaluation && !localEvaluation.includes(version)) throw new LocalCryptoUnavailable("This signature type is unavailable in this evaluation.");
  const algorithm = signatureAlgorithm(version);
  if (signingKeyAlgorithm(publicKey) !== algorithm || signature.length !== signatureBytes(version)) return false;
  if (mrmProfile(algorithm)) return (await recoverFalconPrefix(signature, message, publicKey, version))?.length === 0;
  const bytes = decodeSigningKey(publicKey, "public");
  if (algorithm === ED25519) return verifyEd25519(signature, message, bytes, options);
  if (algorithm === ECDSA_P256) return (await import("./p256Signing.js")).verifyP256(signature, message, bytes);
  return verifyMlDsa(algorithm, signature, message, bytes);
}

// FALCON-MRM-1024, ePrint 2026/420, Algorithms 3–8. The application
// framing and the specific hash domains are documented in COMPACT_SEALS_V3.
import { shake256 } from "@noble/hashes/sha3.js";
import { falcon1024padded as falcon } from "@noble/post-quantum/falcon.js";
import { bytesEqual, concatenate, utf8 } from "./byteCodec.js";
import { freshRandomBytes } from "./keyRandomness.js";
import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { MRM_RECOVERY_BYTES, MRM_SIGNATURE_BYTES } from "./signatureProfile.js";

const Q = 12289, N = 1024, LAMBDA = 38, GAMMA = 24, K = N - LAMBDA - GAMMA;
const HEADER = 0x7a;
const H1 = utf8.encode("ForgedPQ FALCON-MRM H1");
const H2 = utf8.encode("ForgedPQ FALCON-MRM H2");

// 80 blocks of 163 bits, followed by 27 bits. Each block is big-endian
// in the bit stream and least significant digit first in base q.
function encodePrefix(prefix) {
  if (prefix.length > MRM_RECOVERY_BYTES) throw new Error("Excess message recovery data");
  const padded = new Uint8Array(MRM_RECOVERY_BYTES + 1);
  padded.set(prefix);
  padded[prefix.length] = 0x80;
  const digits = new Uint16Array(K);
  let bit = 0;
  for (let i = 0; i < K; i += 12) {
    const count = Math.min(12, K - i);
    const end = bit + (count === 12 ? 163 : 27);
    let x = 0n;
    for (; bit < end; bit++) x = (x << 1n) | BigInt((padded[bit >> 3] >> (7 - (bit & 7))) & 1);
    for (let j = i; j < i + count; j++) {
      digits[j] = Number(x % 12289n);
      x /= 12289n;
    }
  }
  return digits;
}

function decodePrefix(digits) {
  const padded = new Uint8Array(MRM_RECOVERY_BYTES + 1);
  let bit = 0;
  for (let i = 0; i < K; i += 12) {
    const count = Math.min(12, K - i);
    const bits = count === 12 ? 163 : 27;
    let x = 0n;
    for (let j = i + count - 1; j >= i; j--) x = x * 12289n + BigInt(digits[j]);
    if (x >= (1n << BigInt(bits))) return null;
    for (let j = bit + bits - 1; j >= bit; j--) {
      padded[j >> 3] |= Number(x & 1n) << (7 - (j & 7));
      x >>= 1n;
    }
    bit += bits;
  }
  const marker = padded.findLastIndex(byte => byte !== 0);
  return marker >= 0 && padded[marker] === 0x80 ? padded.slice(0, marker) : null;
}

function pack14(values) {
  const bytes = new Uint8Array(Math.ceil(values.length * 14 / 8));
  let acc = 0, bits = 0, offset = 0;
  for (const digit of values) {
    acc = (acc << 14) | digit;
    bits += 14;
    while (bits >= 8) {
      bits -= 8;
      bytes[offset++] = acc >>> bits;
    }
  }
  if (bits) bytes[offset] = acc << (8 - bits);
  return bytes;
}

// Falcon HashToPoint and the uniform salt use the same big-endian rejection rule.
function absorbWords(words, out, offset) {
  for (let i = 0; i < words.length && offset < out.length; i += 2) {
    const x = (words[i] << 8) | words[i + 1];
    if (x < 5 * Q) out[offset++] = x % Q;
  }
  return offset;
}

function hashToPoint(tag, vector, count, message) {
  const hash = shake256.create().update(tag).update(pack14(vector));
  if (message) hash.update(message);
  const out = new Uint16Array(count);
  try {
    let n = 0;
    while (n < count) n = absorbWords(hash.xof(2 * (count - n + 16)), out, n);
    return out;
  } finally { hash.destroy(); }
}

function randomSalt() {
  const salt = new Uint16Array(GAMMA);
  let n = 0;
  for (let i = 0; i < 8 && n < GAMMA; i++) {
    const bytes = freshRandomBytes(64);
    try { n = absorbWords(bytes, salt, n); }
    finally { bytes.fill(0); }
  }
  if (n !== GAMMA) throw new LocalCryptoUnavailable("Could not obtain a fresh Falcon salt.");
  return salt;
}

export function recoverMrm(signature, message, publicKey) {
  if (signature.length !== MRM_SIGNATURE_BYTES || signature[0] !== HEADER) return null;
  let point;
  try { point = falcon.mrm.recoverPoint(signature.subarray(1), publicKey); }
  catch { return null; }
  const c1 = point.subarray(0, LAMBDA);
  const salted = hashToPoint(H2, c1, N - LAMBDA);
  for (let i = 0; i < salted.length; i++) salted[i] = (point[LAMBDA + i] - salted[i] + Q) % Q;
  if (!bytesEqual(hashToPoint(H1, salted, LAMBDA, message), c1)) return null;
  return decodePrefix(salted.subarray(GAMMA));
}

export function importMrmSigner(seed) {
  const { secretKey, publicKey } = falcon.keygen(seed);
  function sign(message, prefix = new Uint8Array()) {
    const salted = new Uint16Array(N - LAMBDA);
    salted.set(encodePrefix(prefix), GAMMA);
    for (let attempt = 0; attempt < 64; attempt++) {
      salted.set(randomSalt());
      const point = new Uint16Array(N);
      const c1 = hashToPoint(H1, salted, LAMBDA, message);
      const mask = hashToPoint(H2, c1, N - LAMBDA);
      point.set(c1);
      for (let i = 0; i < mask.length; i++) point[LAMBDA + i] = (mask[i] + salted[i]) % Q;
      const entropy = freshRandomBytes(48);
      let pair;
      try { pair = falcon.mrm.sample(point, secretKey, entropy); }
      finally { entropy.fill(0); }
      if (!pair) continue;
      const signature = concatenate([Uint8Array.of(HEADER), pair]);
      const recovered = recoverMrm(signature, message, publicKey);
      if (!recovered || !bytesEqual(recovered, prefix)) throw new Error("Falcon signature self-check failed");
      return signature;
    }
    throw new Error("Falcon signing attempt limit reached");
  }
  return { publicKey, sign, dispose: () => secretKey.fill(0) };
}

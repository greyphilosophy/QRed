import { encode, Tagged } from "cborg";
import { concatenate, sha256, utf8 } from "../byteCodec.js";
import { requireMdoc as check } from "./cbor.js";

export const agreement = { name: "ECDH", namedCurve: "P-256" };

export function importAgreementKey(key) {
  check(key instanceof Map && key.get(1) === 2 && key.get(-1) === 1 && !key.has(-4));
  const x = key.get(-2), y = key.get(-3);
  check(x instanceof Uint8Array && x.length === 32);
  const compressed = typeof y === "boolean";
  check(compressed || (y instanceof Uint8Array && y.length === 32));
  const point = compressed ? concatenate([Uint8Array.of(y ? 3 : 2), x]) : concatenate([Uint8Array.of(4), x, y]);
  return crypto.subtle.importKey("raw", point, agreement, false, []);
}

// ISO 18013-5 §9.1.1.5 and §9.1.3.5 use the same transcript salt but
// distinct peer keys for channel encryption and proof of possession.
export async function sessionKey(privateKey, peer, transcript, label) {
  const salt = await sha256(encode(new Tagged(24, transcript)));
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256));
  try {
    const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
    const algorithm = label === "EMacKey" ? { name: "HMAC", hash: "SHA-256", length: 256 } : { name: "AES-GCM", length: 256 };
    const usage = { SKReader: "encrypt", SKDevice: "decrypt", EMacKey: "verify" }[label];
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: utf8.encode(label) },
      material, algorithm, false, [usage]);
  } finally { secret.fill(0); }
}

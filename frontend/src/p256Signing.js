import { p256 } from "@noble/curves/nist.js";
import { bytesEqual, concatenate, decodeBase64Url, encodeBase64Url } from "./byteCodec.js";

const ec = { name: "ECDSA", namedCurve: "P-256" };
const es256 = { name: "ECDSA", hash: "SHA-256" };

// The file limit is 4 KiB, so a DER SEQUENCE needs at most two length octets.
function singleSequence(bytes) {
  if (bytes[0] !== 0x30) return false;
  const length = bytes[1];
  if (length < 128) return length + 2 === bytes.length;
  if (length === 0x81) return bytes[2] >= 128 && bytes[2] + 3 === bytes.length;
  return length === 0x82 && bytes[2] > 0 && bytes[2] * 256 + bytes[3] + 4 === bytes.length;
}

export function validateP256PublicKey(bytes) {
  if (!p256.utils.isValidPublicKey(bytes)) throw new Error("Invalid P-256 public key.");
}

// Import exactly one unencrypted PKCS#8 or SPKI object for a dedicated signing key.
export async function readP256Pem(text, kind) {
  const secret = kind === "private";
  const label = secret ? "PRIVATE KEY" : "PUBLIC KEY";
  let der, scalar;
  try {
    const block = /^-----BEGIN (PRIVATE KEY|PUBLIC KEY)-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END \1-----$/.exec(text.trim());
    if (!block || block[1] !== label) throw new Error();
    const base64 = block[2].replace(/[\r\n]/g, "");
    der = decodeBase64Url(base64);
    if (btoa(String.fromCharCode(...der)) !== base64 || !singleSequence(der)) throw new Error();
    const key = await crypto.subtle.importKey(secret ? "pkcs8" : "spki", der, ec, true, [secret ? "sign" : "verify"]);
    if (!secret) return new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const jwk = await crypto.subtle.exportKey("jwk", key);
    scalar = decodeBase64Url(jwk.d);
    const point = concatenate([Uint8Array.of(4), decodeBase64Url(jwk.x), decodeBase64Url(jwk.y)]);
    if (!bytesEqual(p256.getPublicKey(scalar, false), point)) throw new Error();
    return scalar.slice();
  } catch {
    throw new Error(`Choose one ${secret ? "unencrypted PKCS#8 private" : "SPKI public"} P-256 key in PEM format.`);
  } finally {
    der?.fill(0);
    scalar?.fill(0);
  }
}

export async function importP256Signer(scalar) {
  if (!p256.utils.isValidSecretKey(scalar)) throw new Error("Invalid P-256 private key.");
  const publicKey = p256.getPublicKey(scalar, false);
  const key = await crypto.subtle.importKey("jwk", {
    kty: "EC", crv: ec.namedCurve, d: encodeBase64Url(scalar),
    x: encodeBase64Url(publicKey.subarray(1, 33)), y: encodeBase64Url(publicKey.subarray(33)),
  }, ec, false, ["sign"]);
  return {
    publicKey,
    async sign(message) {
      const raw = new Uint8Array(await crypto.subtle.sign(es256, key, message));
      const sig = p256.Signature.fromBytes(raw, "compact");
      if (!sig.hasHighS()) return raw;
      return new p256.Signature(sig.r, p256.Point.Fn.ORDER - sig.s).toBytes("compact");
    },
  };
}

export async function verifyP256(signature, message, publicKey) {
  try {
    if (p256.Signature.fromBytes(signature, "compact").hasHighS()) return false;
    const key = await crypto.subtle.importKey("raw", publicKey, ec, false, ["verify"]);
    return await crypto.subtle.verify(es256, key, signature, message);
  } catch { return false; }
}

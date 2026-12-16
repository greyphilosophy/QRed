import { Point } from "@noble/ed25519";
import { decode as fromBase58, encode as toBase58 } from "base58-universal";
import { decodeBase64Url, encodeBase64Url } from "../byteCodec.js";
import { token } from "../registry/identifiers.js";
import { ED25519, ML_DSA_44, ML_DSA_65 } from "../signatureProfile.js";
import { normalizeSigningKey } from "../signingKeys.js";
import { P256 } from "./keyReference.js";

const MAX_METHODS = 64;

function check(value) {
  if (!value) throw Error("Invalid DID document");
}

export function ed25519(bytes) {
  const point = Point.fromBytes(bytes, false);
  check(!point.isSmallOrder() && point.isTorsionFree());
  return { algorithm: ED25519, publicKey: encodeBase64Url(bytes) };
}

async function p256(point) {
  await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: P256 }, false, ["verify"]);
  const parity = point.length === 33 ? point[0] : 2 + (point[64] & 1);
  return { algorithm: P256, publicKey: "z" + toBase58(Uint8Array.of(0x80, 0x24, parity, ...point.slice(1, 33))) };
}

function coordinate(value) {
  check(typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value));
  const bytes = decodeBase64Url(value);
  check(encodeBase64Url(bytes) === value);
  return bytes;
}

function jwkKey(jwk) {
  check(jwk && typeof jwk === "object" && !("d" in jwk || "priv" in jwk || "k" in jwk));
  const { kty, crv, alg, x, y, pub, use, key_ops: operations } = jwk;
  if (use !== undefined && use !== "sig") return null;
  if (operations !== undefined && !(Array.isArray(operations) && operations.length === 1 && operations[0] === "verify")) return null;
  if (kty === "OKP" && crv === ED25519) {
    check(alg === undefined || alg === "EdDSA" || alg === ED25519);
    return ed25519(coordinate(x));
  }
  if (kty === "EC" && crv === P256) {
    check(alg === undefined || alg === "ES256");
    return p256(Uint8Array.of(4, ...coordinate(x), ...coordinate(y)));
  }
  if (kty === "AKP" && (alg === ML_DSA_44 || alg === ML_DSA_65)) {
    check(typeof pub === "string");
    const publicKey = `QRed-${alg}-public:${pub}`;
    check(normalizeSigningKey(publicKey, "public") === publicKey);
    return { algorithm: alg, publicKey };
  }
  return null;
}

function readKey(method) {
  const { type, publicKeyMultibase: value, publicKeyBase58, publicKeyJwk } = method;
  check(Object.keys(method).filter(key => key.startsWith("publicKey")).length === 1);
  if (type === "JsonWebKey2020" || type === "JsonWebKey") return jwkKey(publicKeyJwk);
  if (type === "Ed25519VerificationKey2018") {
    check(typeof publicKeyBase58 === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(publicKeyBase58));
    return ed25519(fromBase58(publicKeyBase58));
  }
  if (type !== "Multikey" && type !== "Ed25519VerificationKey2020") return null;
  if (typeof value !== "string" || !/^z[1-9A-HJ-NP-Za-km-z]{47,48}$/.test(value)) return null;
  const bytes = fromBase58(value.slice(1));
  if (bytes.length === 34 && bytes[0] === 0xed && bytes[1] === 0x01) return ed25519(bytes.subarray(2));
  if (type === "Multikey" && bytes.length === 35 && bytes[0] === 0x80 && bytes[1] === 0x24 &&
      [2, 3].includes(bytes[2])) return p256(bytes.subarray(2));
  return null;
}

function active(record) {
  return record && !record.deactivated && record.revoked === undefined &&
    (record.expires === undefined || Date.parse(record.expires) > Date.now()) &&
    (record.validUntil === undefined || Date.parse(record.validUntil) > Date.now()) &&
    (record.validFrom === undefined || Date.parse(record.validFrom) <= Date.now());
}

export function assertionKeys(plan, document) {
  return relationshipKeys(plan, document, "assertionMethod");
}

export function accreditationKeys(plan, document) {
  return relationshipKeys(plan, document, "authentication");
}

async function relationshipKeys({ did, keyId }, document, relationship) {
  check(document?.id === did && active(document));
  const { verificationMethod = [], [relationship]: permitted = [] } = document;
  check([verificationMethod, permitted].every(list => Array.isArray(list) && list.length <= MAX_METHODS));
  const methods = new Map(), asserted = new Set();

  function absolute(id) {
    check(typeof id === "string");
    const full = id.startsWith("#") ? did + id : id;
    check(full.startsWith(did + "#") && token(full.slice(did.length + 1)));
    return full;
  }

  function define(method) {
    const id = absolute(method?.id);
    check(!methods.has(id) && methods.size < MAX_METHODS);
    methods.set(id, method);
    return id;
  }

  verificationMethod.forEach(define);
  for (const entry of permitted) {
    const id = typeof entry === "string" ? absolute(entry) : define(entry);
    check(!asserted.has(id));
    asserted.add(id);
  }

  const keys = [];
  for (const id of asserted) {
    if (keyId && keyId !== id) continue;
    const method = methods.get(id);
    if (method?.controller !== did || !active(method)) continue;
    const key = await readKey(method);
    if (key) keys.push({ id, ...key });
  }
  return keys;
}

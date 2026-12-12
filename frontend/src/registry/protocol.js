import { decode as fromBase58 } from "base58-universal";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { base64url, compactVerify, importJWK } from "jose";
import { registryClock } from "./clock.js";
import { MAX_BYTES } from "./transport.js";
export { MAX_BYTES };

const token = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);
const label = value => typeof value === "string" && value.length <= 160 && value.trim() === value &&
  !!value && !/[\p{Cc}\p{Bidi_Control}\p{Cs}\uFFFD]/u.test(value);

function check(ok, what) {
  if (!ok) throw Error("Invalid registry " + what);
}

function fields(obj, names) {
  check(obj && Object.getPrototypeOf(obj) === Object.prototype && Object.keys(obj).length === names.length &&
    names.every(key => Object.hasOwn(obj, key)), "fields");
}

function timestamp(value) {
  check(typeof value === "string" && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(value),
    "UTC timestamp");
  const ms = Date.parse(value);
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10), "calendar date");
  return ms;
}

function domainName(name) {
  return typeof name === "string" && name.length <= 253 && /\.[a-z]{2,63}$/.test(name) &&
    name.split(".").every(part => !part.startsWith("xn--") && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
}

export function isWebDid(id) {
  if (typeof id !== "string" || id.length > 256 || !id.startsWith("did:web:")) return false;
  const [domain, ...path] = id.slice(8).split(":");
  return domainName(domain) && path.length <= 8 && path.every(token);
}

export function isWebMethod(id) {
  if (typeof id !== "string" || id.length > 256) return false;
  const [controller, fragment, extra] = id.split("#");
  return extra === undefined && isWebDid(controller) && token(fragment);
}

function validId(id, domain) {
  if (isWebDid(id)) return id.split(":")[2] === domain;
  if (typeof id !== "string" || id.length > 256 || !id.startsWith("https://") || !URL.canParse(id)) return false;
  const url = new URL(id);
  return !url.username && !url.password && !url.port && !/[?#]/.test(id) &&
    url.hostname === domain && (url.href === id || url.origin === id);
}

function checkKey(key, issuer, schema) {
  const datesOnly = schema === 3 || (schema === "admin" && !Object.hasOwn(key, "state"));
  const names = ["id", "publicKeyMultibase", "effectiveAt", "expiresAt"];
  fields(key, datesOnly ? names : [...names, "state"]);
  const start = timestamp(key.effectiveAt), end = timestamp(key.expiresAt);
  check(datesOnly ? start <= end : start < end, "key dates");
  if (!datesOnly) check(["active", "retired", "revoked"].includes(key.state), "key state");
  const { id, publicKeyMultibase: material } = key;
  check(typeof material === "string" && /^z[1-9A-HJ-NP-Za-km-z]{48}$/.test(material), "multibase");
  const bytes = fromBase58(material.slice(1));
  check(bytes.length === 35 && bytes[0] === 0x80 && bytes[1] === 0x24 && [2, 3].includes(bytes[2]), "P-256 key");
  if (isWebMethod(id)) {
    const controller = id.split("#")[0];
    check(controller.split(":")[2] === issuer.domain && (!isWebDid(issuer.id) || controller === issuer.id), "controller");
  } else check(id === "did:key:" + material, "key ID");
}

export function validateIssuer(issuer, schema = 2) {
  fields(issuer, ["id", "organization", "domain", "jurisdiction", "credentialTypes", "effectiveAt", "expiresAt", "state", "keys"]);
  const { id, organization, jurisdiction, domain, state, credentialTypes: types, keys } = issuer;
  check(domainName(domain) && validId(id, domain), "issuer ID or domain");
  check(label(organization) && label(jurisdiction), "organization or jurisdiction");
  check(Array.isArray(types) && types.length > 0 && types.length <= 64 &&
    types.every(token) && new Set(types).size === types.length, "credential types");
  check(["active", "suspended", "revoked"].includes(state), "issuer state");
  check(timestamp(issuer.effectiveAt) < timestamp(issuer.expiresAt), "issuer dates");
  check(Array.isArray(keys) && keys.length > 0 && keys.length <= 64, "keys");
  for (const key of keys) checkKey(key, issuer, schema);
  check(new Set(keys.map(k => k.id)).size === keys.length &&
    new Set(keys.map(k => k.publicKeyMultibase)).size === keys.length, "duplicate key");
  return issuer;
}

export function validateSnapshot(snapshot) {
  const common = ["schema", "authority", "version", "issuedAt", "issuers"];
  fields(snapshot, snapshot?.schema === 1 ? [...common, "refreshAfter", "expiresAt"] : common);
  const { schema, authority, version, issuers } = snapshot;
  check([1, 2, 3].includes(schema) && token(authority) && Number.isSafeInteger(version) && version > 0, "identity");
  const start = timestamp(snapshot.issuedAt);
  if (schema === 1) {
    const refresh = timestamp(snapshot.refreshAfter), end = timestamp(snapshot.expiresAt);
    check(start < refresh && refresh < end && end - start <= 31 * 86400000, "snapshot dates");
  }
  check(Array.isArray(issuers) && issuers.length <= 4096, "issuer count");
  const ids = new Set(), methods = new Map(), disabled = new Map();
  for (const issuer of issuers) {
    validateIssuer(issuer, schema);
    check(!ids.has(issuer.id), "duplicate issuer");
    ids.add(issuer.id);
    for (const { id, publicKeyMultibase, effectiveAt, expiresAt } of issuer.keys) {
      if (schema === 3) {
        const empty = Date.parse(effectiveAt) === Date.parse(expiresAt);
        check(!disabled.has(publicKeyMultibase) || disabled.get(publicKeyMultibase) === empty, "conflicting key exclusion");
        disabled.set(publicKeyMultibase, empty);
      }
      check(!methods.has(id) || methods.get(id) === publicKeyMultibase, "conflicting key ID");
      methods.set(id, publicKeyMultibase);
    }
  }
  return snapshot;
}

function canonicalBytes(part) {
  const bytes = base64url.decode(part);
  check(base64url.encode(bytes) === part, "base64url");
  return bytes;
}

export const PQ_ALGORITHM = "ML-DSA-65";

export function registryAlgorithm(pin) {
  return pin.jwk.kty === "AKP" ? PQ_ALGORITHM : "ES256";
}

export function signatureSize(pin) {
  return registryAlgorithm(pin) === PQ_ALGORITHM ? ml_dsa65.lengths.signature : 64;
}

export function validateConfig(config) {
  fields(config, ["authority", "minimumVersion", "anchors"]);
  const { authority, minimumVersion, anchors } = config;
  check(token(authority) && Number.isSafeInteger(minimumVersion) && minimumVersion > 0, "pinned identity");
  check(Array.isArray(anchors) && anchors.length > 0 && anchors.length <= 8, "anchors");
  for (const anchor of anchors) {
    fields(anchor, ["kid", "jwk"]);
    const { kid, jwk } = anchor;
    check(token(kid), "pin ID");
    if (jwk?.kty === "AKP") {
      fields(jwk, ["kty", "alg", "pub"]);
      check(jwk.alg === PQ_ALGORITHM && typeof jwk.pub === "string" && jwk.pub.length === 2603 &&
        canonicalBytes(jwk.pub).length === ml_dsa65.lengths.publicKey, "ML-DSA-65 pin");
      continue;
    }
    fields(jwk, ["kty", "crv", "x", "y"]);
    check(jwk.kty === "EC" && jwk.crv === "P-256" &&
      [jwk.x, jwk.y].every(n => typeof n === "string" && n.length === 43 && canonicalBytes(n).length === 32), "pin");
  }
  check(new Set(anchors.map(a => a.kid)).size === anchors.length, "duplicate pin ID");
  check(anchors.every(pin => registryAlgorithm(pin) === registryAlgorithm(anchors[0])), "mixed authority algorithms");
  return config;
}

function readJson(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const obj = JSON.parse(text);
  check(JSON.stringify(obj) === text, "JSON encoding");
  return obj;
}

export async function authenticateRegistry(jws, config, now = Date.now()) {
  validateConfig(config);
  check(typeof jws === "string" && jws.length <= MAX_BYTES && /^[\w-]{1,512}\.[\w-]+\.[\w-]{1,4412}$/.test(jws), "envelope");
  const [header, body, signature] = jws.split(".");
  const params = readJson(canonicalBytes(header));
  fields(params, ["alg", "typ", "kid"]);
  check(params.typ === "qred-issuer-registry+jws", "signature profile");
  const pin = config.anchors.find(anchor => anchor.kid === params.kid);
  check(pin, "signing key");
  check(params.alg === registryAlgorithm(pin), "pinned signature algorithm");
  check(signature.length === Math.ceil(signatureSize(pin) * 4 / 3), "signature length");
  const signatureBytes = canonicalBytes(signature);
  const payload = canonicalBytes(body);
  if (params.alg === PQ_ALGORITHM) {
    const input = new TextEncoder().encode(header + "." + body);
    check(ml_dsa65.verify(signatureBytes, input, base64url.decode(pin.jwk.pub)), "ML-DSA-65 signature");
  } else {
    const publicKey = await importJWK(pin.jwk, "ES256");
    await compactVerify(jws, publicKey, { algorithms: ["ES256"] });
  }
  const snapshot = validateSnapshot(readJson(payload));
  check(snapshot.authority === config.authority && snapshot.version >= config.minimumVersion, "authority or version");
  check(Date.parse(snapshot.issuedAt) <= now, "future issue date");
  return snapshot;
}

export function freshness(snapshot, now = registryClock(snapshot).now) {
  if (!snapshot || !(now >= Date.parse(snapshot.issuedAt))) return "unavailable";
  if (snapshot.schema >= 2) return registryClock(snapshot).checkedAt ? "current" : "stale";
  if (now >= Date.parse(snapshot.expiresAt)) return "expired";
  return now < Date.parse(snapshot.refreshAfter) ? "current" : "stale";
}

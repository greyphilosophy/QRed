import { Inflate } from "pako/lib/inflate.js";
import { concatenate, decodeBase64Url, encodeBase64Url, sha256, utf8 } from "../byteCodec.js";
import { parseJson } from "../parseJson.js";
import directory from "../registry/vci/vci_snapshot.json" with { type: "json" };
import { assembleChunks } from "./chunks.js";
import { HealthCardError, check } from "./error.js";
import { MAX_HEALTH_CARD_FILE_BYTES } from "./limits.js";
import { healthFields } from "./fields.js";
import { issuerLookup } from "./issuerLookup.js";

export { assembleChunks, parseChunk } from "./chunks.js";
export { MAX_HEALTH_CARD_FILE_BYTES, MAX_HEALTH_CARD_CHUNKS } from "./limits.js";

function decode(value) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value));
  const bytes = decodeBase64Url(value);
  check(encodeBase64Url(bytes) === value);
  return bytes;
}

function readClaims(encoded) {
  const inflater = new Inflate({ raw: true, chunkSize: 16384 });
  const chunks = [];
  let size = 0;
  inflater.onData = chunk => {
    size += chunk.length;
    check(size <= 256 * 1024);
    chunks.push(chunk);
  };
  check(inflater.push(decode(encoded), false) && inflater.ended && !inflater.err && !inflater.strm.avail_in);
  return parseJson(concatenate(chunks));
}

function resolveIssuer(snapshot, iss) {
  check(typeof iss === "string" && /^https:\/\/[^\s?#\\@]+$/.test(iss) && !iss.endsWith("/"));
  const matches = snapshot.issuerInfo.filter(row => row.issuer.iss === iss);
  check(matches.length === 1, "unknown");
  return matches[0];
}

async function importKey(key, kid) {
  const { crv, kty, x, y } = key;
  check(kty === "EC" && crv === "P-256" && key.alg === "ES256" && key.use === "sig" && !("d" in key)
    && decode(x).length === 32 && decode(y).length === 32, "unknown");
  const point = { crv, kty, x, y };
  const thumbprint = await sha256(utf8.encode(JSON.stringify(point)));
  check(encodeBase64Url(thumbprint) === kid, "unknown");
  return crypto.subtle.importKey("jwk", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

function checkRid(rid) {
  check(rid === undefined || (typeof rid === "string" && /^[a-zA-Z0-9_-]{1,24}$/.test(rid)));
}

function checkRevocation(row, key, { nbf, vc }) {
  const rid = vc?.rid;
  checkRid(rid);
  const lists = (row.crls ?? []).filter(list => list.kid === key.kid);
  if (!lists.length && key.crlVersion === undefined) return;
  const [list] = lists;
  check(lists.length === 1 && list.method === "rid" && Array.isArray(list.rids) &&
    (key.crlVersion === undefined || String(list.ctr) === String(key.crlVersion)), "unknown");
  if (rid !== undefined) {
    for (const value of list.rids) {
      const [id, cutoff] = value.split(".");
      if (id === rid) check(cutoff !== undefined && nbf >= Number(cutoff), "revoked");
    }
  }
}

function validTime(seconds) {
  return Number.isFinite(seconds) && seconds >= 0 && seconds < 253402300800;
}

function checkDates({ nbf, exp }, now = Date.now()) {
  check(Number.isFinite(now) && validTime(nbf) && now >= nbf * 1000
    && (exp === undefined || (validTime(exp) && now < exp * 1000)), "validity");
}

async function verifyJws(jws, { snapshot = directory, now } = {}) {
  check(typeof jws === "string" && jws.length <= MAX_HEALTH_CARD_FILE_BYTES);
  const parts = jws.split(".");
  const [header, payload, signature] = parts;
  check(parts.length === 3 && header.length <= 1024 && signature.length === 86);
  const protectedHeader = parseJson(decode(header));
  const { alg, zip, kid, typ } = protectedHeader;
  check(alg === "ES256" && zip === "DEF" && typeof kid === "string" && /^[a-zA-Z0-9_-]{43}$/.test(kid)
    && (typ === undefined || typ === "JWT") && Object.keys(protectedHeader).every(k => ["alg", "zip", "kid", "typ"].includes(k)));
  const proof = decode(signature);
  const claims = readClaims(payload);
  const { iss, nbf, exp, vc } = claims;
  const row = resolveIssuer(snapshot, iss);
  const keys = row.keys.filter(key => key.kid === kid);

  async function authenticate(key) {
    const publicKey = await importKey(key, kid);
    check(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, proof,
      utf8.encode(header + "." + payload)), "signature");
    checkDates(claims, now);
    checkRevocation(row, key, claims);
    return {
      issuerName: row.issuer.name, issuerUrl: iss, keyId: kid,
      sharedKey: snapshot.issuerInfo.some(other => other.issuer.iss !== iss &&
        other.keys.some(({ x, y }) => x === key.x && y === key.y)),
      snapshotTime: snapshot.time, lastRetrieved: row.lastRetrieved, historical: row.lastRetrieved !== snapshot.time,
      validFrom: new Date(nbf * 1000).toISOString(), validUntil: exp === undefined ? null : new Date(exp * 1000).toISOString(),
      fields: healthFields(vc),
    };
  }

  if (keys.length === 1) return authenticate(keys[0]);
  check(keys.length === 0, "unknown");
  const lookup = issuerLookup(row, snapshot.time, kid, authenticate);
  check(lookup, "unknown");
  check(decode(kid).length === 32);
  checkDates(claims, now);
  checkRid(vc?.rid);
  healthFields(vc);
  const error = new HealthCardError("unknown");
  error.lookup = lookup;
  throw error;
}

async function verify(read, options) {
  try {
    return await verifyJws(read(), options);
  } catch (error) {
    throw error instanceof HealthCardError ? error : new HealthCardError();
  }
}

export function verifySmartHealthCard(texts, options) {
  return verify(() => {
    const { complete, jws } = assembleChunks(texts);
    check(complete, "incomplete");
    return jws;
  }, options);
}

export function verifyHealthCardFile(bytes, options) {
  return verify(() => {
    check(ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1 && bytes.byteLength <= MAX_HEALTH_CARD_FILE_BYTES);
    const { verifiableCredential } = parseJson(bytes);
    check(Array.isArray(verifiableCredential) && verifiableCredential.length);
    check(verifiableCredential.length === 1, "multiple");
    return verifiableCredential[0];
  }, options);
}

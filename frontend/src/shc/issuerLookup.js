import { lookupHost, readKeyDocument } from "../external/keyTransport.js";
import { HealthCardError, check } from "./error.js";

const keyFields = new Set(["kty", "kid", "use", "alg", "crv", "x", "y", "key_ops"]);

function uniqueKeyIds(keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 64) return false;
  const ids = keys.map(key => key?.kid);
  return ids.every(id => typeof id === "string" && id.length > 0) && new Set(ids).size === keys.length;
}

function publishedKey(body, kid) {
  const keys = body?.keys;
  check(uniqueKeyIds(keys) && Object.keys(body).length === 1, "lookup");
  const match = keys.find(key => key.kid === kid);
  check(match && Object.keys(match).every(name => keyFields.has(name)), "lookup");
  const operations = match.key_ops;
  check(operations === undefined || (Array.isArray(operations) && operations.length === 1 && operations[0] === "verify"), "lookup");
  return match;
}

export function issuerLookup(row, snapshotTime, kid, authenticate) {
  if (!uniqueKeyIds(row.keys) || row.lastRetrieved !== snapshotTime || row.crls?.some(list => list.kid === kid)) return null;
  const { iss: issuerUrl, name: issuerName } = row.issuer;
  const url = issuerUrl + "/.well-known/jwks.json";
  if (!/^https:\/\/[a-z0-9.-]+(?:\/[\w.+~-]+)*$/.test(issuerUrl) || !lookupHost(url)) return null;

  let used = false;
  async function confirm({ signal } = {}) {
    check(!used, "lookup");
    used = true;
    try {
      const key = await readKeyDocument(url, signal, body => publishedKey(body, kid));
      const result = await authenticate(key);
      check(!signal?.aborted, "lookup");
      return { ...result, lookup: { url } };
    } catch (error) {
      if (error instanceof HealthCardError && ["signature", "validity", "revoked"].includes(error.code)) throw error;
      throw new HealthCardError("lookup");
    }
  }

  return Object.freeze({ issuerName, issuerUrl, url, confirm });
}

import { planLookup } from "../external/providers.js";
import { isWebDid, isWebMethod } from "../registry/identifiers.js";

export function isIssuerDid(value) {
  return isWebDid(value) || (typeof value === "string" && planLookup(value)?.did === value);
}

export function isIssuerMethod(value) {
  return isWebMethod(value) || (typeof value === "string" && planLookup(value)?.keyId === value);
}

function issuerDid(issuer) {
  if (issuer.startsWith("did:")) return issuer;
  const https = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9._/-]*)?$/.exec(issuer);
  if (!https) return null;
  const [, host, path] = https;
  return "did:web:" + host + (path && path !== "/" ? path.replaceAll("/", ":") : "");
}

export function lookupIdentifier({ issuer, keyId, proofValid, publicKeyMultibase }, snapshot) {
  if (!issuer || !keyId || proofValid === false) return null;
  const did = issuerDid(issuer);
  const embedded = proofValid === true && keyId === "did:key:" + publicKeyMultibase;
  if (!did || (!embedded && proofValid !== null)) return null;
  const identifier = embedded ? did : keyId;
  const plan = planLookup(identifier);
  if (plan?.did !== did || (!embedded && plan.keyId !== keyId)) return null;
  if (snapshot?.issuers.some(entry => issuerDid(entry.id) === did || entry.keys.some(key =>
    key.id === keyId || key.publicKeyMultibase === publicKeyMultibase))) return null;
  return identifier;
}

export function publishedKey(result, snapshot, keys) {
  const identifier = keys && lookupIdentifier(result, snapshot);
  if (!identifier) return;
  const candidate = keys.find(key => key.algorithm === "P-256" && (result.proofValid
    ? key.id.startsWith(identifier + "#") && key.publicKey === result.publicKeyMultibase : key.id === result.keyId));
  if (!candidate || snapshot?.issuers.some(entry => entry.keys.some(key =>
    key.id === candidate.id || key.publicKeyMultibase === candidate.publicKey))) return;
  return candidate.publicKey;
}

export function issuerKey(issuer, keyId, snapshot, externalKeys) {
  const local = snapshot?.issuers.find(entry => entry.id === issuer)?.keys.find(key => key.id === keyId);
  return local?.publicKeyMultibase ?? publishedKey({ issuer, keyId, proofValid: null }, snapshot, externalKeys);
}

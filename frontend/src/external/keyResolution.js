import { token } from "../registry/identifiers.js";
import { matchesFingerprint } from "./keyReference.js";
import { planLookup, samePlan } from "./providers.js";

function issuerDid(issuer) {
  if (issuer.startsWith("did:")) return issuer;
  const https = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9._/-]*)?$/.exec(issuer);
  if (!https) return null;
  const [, host, path] = https;
  return "did:web:" + host + (path && path !== "/" ? path.replaceAll("/", ":") : "");
}

function knownKey(snapshot, method, fingerprint) {
  return snapshot?.issuers.some(issuer => issuer.keys.some(key =>
    key.id === method || key.publicKeyMultibase === fingerprint));
}

export function planForKey({ format, issuer, verificationMethod, fingerprint }, snapshot, suppliedIdentifier) {
  if (format === "w3c" && !verificationMethod) return null;
  if (!issuer) {
    return format === "qred" && !verificationMethod && fingerprint ? planLookup(suppliedIdentifier) : null;
  }

  const did = issuerDid(issuer);
  if (!did) return null;
  const embedded = format === "w3c" && fingerprint && verificationMethod === "did:key:" + fingerprint;
  const plan = planLookup(embedded ? did : verificationMethod || did);
  if (plan?.did !== did || (!embedded && verificationMethod && plan.keyId !== verificationMethod)) return null;
  if (snapshot?.issuers.some(entry => issuerDid(entry.id) === did) || knownKey(snapshot, verificationMethod, fingerprint)) return null;
  return plan;
}

export async function selectPublishedKey(reference, keys, approved, snapshot) {
  const plan = planForKey(reference, snapshot, approved?.keyId || approved?.did);
  if (!samePlan(plan, approved)) return;

  let match;
  for (const key of keys) {
    if (key.algorithm !== reference.algorithm || typeof key.id !== "string" || !key.publicKey) continue;
    if (!key.id.startsWith(plan.did + "#") || !token(key.id.slice(plan.did.length + 1))) continue;
    if (plan.keyId && key.id !== plan.keyId) continue;
    if (reference.fingerprint !== null && !await matchesFingerprint(reference, key.publicKey)) continue;
    if (match || knownKey(snapshot, key.id, key.publicKey)) return;
    match = { publicKey: key.publicKey, source: { id: key.id, provider: plan.provider, host: plan.host } };
  }
  return match;
}

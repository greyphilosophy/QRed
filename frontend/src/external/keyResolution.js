import { token } from "../registry/identifiers.js";
import { sha256 } from "#qred-verification";
import { matchesFingerprint } from "./keyReference.js";
import { lookupIdentifier, planLookup, planNativeLookup, samePlan } from "./providers.js";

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

export function planForKey({ format, issuer, verificationMethod, fingerprint, algorithm }, snapshot, suppliedIdentifier) {
  if (format === "qred") {
    if (!fingerprint || (!issuer && verificationMethod)) return null;
    const plan = planNativeLookup(verificationMethod || issuer || suppliedIdentifier, algorithm);
    if (!plan || (issuer && (plan.accountId || plan.did) !== issuer)) return null;
    return verificationMethod && plan.keyId !== verificationMethod ? null : plan;
  }

  if (format !== "w3c" || !verificationMethod || !issuer) return null;
  const did = issuerDid(issuer);
  if (!did) return null;
  const embedded = fingerprint && verificationMethod === "did:key:" + fingerprint;
  const plan = planLookup(embedded ? did : verificationMethod);
  if (plan?.did !== did || (!embedded && plan.keyId !== verificationMethod)) return null;
  if (snapshot?.issuers.some(entry => issuerDid(entry.id) === did) || knownKey(snapshot, verificationMethod, fingerprint)) return null;
  return plan;
}

export async function selectPublishedKey(reference, keys, approved, snapshot) {
  const plan = planForKey(reference, snapshot, lookupIdentifier(approved));
  if (!samePlan(plan, approved)) return;

  const owner = plan.accountId || plan.did;
  let match;
  for (const key of keys) {
    if (key.algorithm !== reference.algorithm || typeof key.id !== "string" || !key.publicKey) continue;
    if (!key.id.startsWith(owner + "#") || !token(key.id.slice(owner.length + 1))) continue;
    if (plan.keyId && key.id !== plan.keyId) continue;
    if (reference.fingerprint !== null && !await matchesFingerprint(reference, key.publicKey, sha256)) continue;
    if (match || knownKey(snapshot, key.id, key.publicKey)) return;
    const source = { id: key.id, provider: plan.provider, host: plan.host };
    if (plan.provider === "cheqd" && key.savedAt) source.savedAt = key.savedAt;
    if (plan.accountId) source.account = plan.username;
    match = { publicKey: key.publicKey, source };
  }
  return match;
}

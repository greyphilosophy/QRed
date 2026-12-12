import { credentialKeyReference } from "../external/keyReference.js";
import { planForKey, selectPublishedKey } from "../external/keyResolution.js";
import { planLookup } from "../external/providers.js";
import { isWebDid, isWebMethod } from "../registry/identifiers.js";

export function isIssuerDid(value) {
  return isWebDid(value) || (typeof value === "string" && planLookup(value)?.did === value);
}

export function isIssuerMethod(value) {
  return isWebMethod(value) || (typeof value === "string" && planLookup(value)?.keyId === value);
}

function lookupReference(result) {
  const { issuer, keyId, proofValid, publicKeyMultibase } = result;
  if (!issuer || typeof keyId !== "string") return null;
  if (keyId.startsWith("did:key:")) {
    if (proofValid !== true || !publicKeyMultibase || keyId !== "did:key:" + publicKeyMultibase) return null;
  } else if (proofValid !== null) return null;
  return credentialKeyReference(result);
}

export function credentialPlan(result, snapshot) {
  const reference = lookupReference(result);
  return reference && planForKey(reference, snapshot);
}

export async function publishedKey(result, snapshot, keys, approved) {
  const reference = lookupReference(result);
  if (reference) return selectPublishedKey(reference, keys, approved, snapshot);
}

export async function issuerKey(issuer, keyId, snapshot, externalKeys) {
  const reference = credentialKeyReference({ issuer, keyId });
  if (reference.fingerprint) return reference.fingerprint;
  const local = snapshot?.issuers.find(entry => entry.id === reference.issuer)
    ?.keys.find(key => key.id === reference.verificationMethod);
  if (local || !externalKeys) return local?.publicKeyMultibase;
  const plan = planForKey(reference, snapshot);
  const match = plan && await selectPublishedKey(reference, externalKeys, plan, snapshot);
  return match?.publicKey;
}

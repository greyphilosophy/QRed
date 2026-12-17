import { planForKey, selectPublishedKey } from "./keyResolution.js";
import { sealKeyReference } from "./keyReference.js";
import { isLocalSealVersion, requiresSeparateKey, signatureAlgorithm } from "../signatureProfile.js";

// Carried through page copies for this review, omitted by JSON serialization.
export const nativeVerificationKey = Symbol("nativeVerificationKey");

export function lookupScope(page) {
  if (!isLocalSealVersion(page?.version) || !page.key_id || !page.record_id) return null;
  return JSON.stringify([page.version, page.key_id, page.issuer_did, page.timestamp,
    page.page_count, page.document_root || page.record_id]);
}

export function lookupTarget(results, { recheck = false } = {}) {
  const version = results[0]?.version;
  if (isLocalSealVersion(version) && requiresSeparateKey(signatureAlgorithm(version))) return null;
  const scope = lookupScope(results[0]);
  if (!scope || !results.every(page => lookupScope(page) === scope)) return null;
  const previousKey = results[0][nativeVerificationKey]?.remembered && results[0][nativeVerificationKey].publicKey;
  if (recheck && previousKey) {
    if (!results.every(page => page.status === "VALID" && page.signature_valid &&
      page[nativeVerificationKey]?.remembered && page[nativeVerificationKey].publicKey === previousKey)) return null;
  } else if (!results.every(page => page.status === "UNVERIFIED")) return null;
  const reference = sealKeyReference(results[0]);
  const plan = planForKey(reference);
  if (reference.issuer && !plan) return null;
  return { scope, reference, plan, ...(previousKey && { previousKey }) };
}

export async function matchingKey(target, keys, plan) {
  const match = await selectPublishedKey(target.reference, keys, plan);
  if (target.previousKey && target.previousKey !== match?.publicKey) return;
  return match && { scope: target.scope, ...match };
}

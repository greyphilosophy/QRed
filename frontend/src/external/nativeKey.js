import { planForKey, selectPublishedKey } from "./keyResolution.js";
import { sealKeyReference } from "./keyReference.js";
import { isLocalSealVersion } from "../signatureProfile.js";

export function lookupScope(page) {
  if (!isLocalSealVersion(page?.version) || !page.key_id || !page.record_id) return null;
  return JSON.stringify([page.version, page.key_id, page.issuer_did, page.timestamp,
    page.page_count, page.document_root || page.record_id]);
}

export function lookupTarget(results) {
  const scope = lookupScope(results[0]);
  if (!scope || !results.every(page => page.status === "UNVERIFIED" && lookupScope(page) === scope)) return null;
  const reference = sealKeyReference(results[0]);
  const plan = planForKey(reference);
  if (reference.issuer && !plan) return null;
  return { scope, reference, plan };
}

export async function matchingKey(target, keys, plan) {
  const match = await selectPublishedKey(target.reference, keys, plan);
  return match && { scope: target.scope, ...match };
}

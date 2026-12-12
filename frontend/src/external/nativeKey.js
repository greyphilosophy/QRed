import { computeKeyId } from "../sealSignature.js";
import { isLocalSealVersion } from "../signatureProfile.js";

export function lookupScope(page) {
  if (!isLocalSealVersion(page?.version) || !page.key_id || !page.record_id) return null;
  return JSON.stringify([page.version, page.key_id, page.issuer_did, page.timestamp,
    page.page_count, page.document_root || page.record_id]);
}

export function lookupTarget(results) {
  const scope = lookupScope(results[0]);
  if (!scope || !results.every(page => page.status === "UNVERIFIED" && lookupScope(page) === scope)) return null;
  const { algorithm, key_id, issuer_did } = results[0];
  return { scope, algorithm, key_id, issuer_did };
}

export async function matchingKey(target, keys, plan) {
  if (target.issuer_did && target.issuer_did !== (plan.keyId || plan.did)) return null;
  const matches = [];
  for (const key of keys) {
    if (key.algorithm === target.algorithm && await computeKeyId(key.publicKey) === target.key_id) matches.push(key);
  }
  if (matches.length !== 1) return null;
  const [{ id, publicKey }] = matches;
  return { scope: target.scope, publicKey, source: { id, provider: plan.provider, host: plan.host } };
}

import list from "./account-issuers.json";
import trustedAuthorities from "../trustedAuthorities.json";

function covers(record, signedAt) {
  return record.state === "active" && Date.parse(record.effectiveAt) <= signedAt &&
    (record.expiresAt === null || signedAt < Date.parse(record.expiresAt));
}

export function accountIssuer({ version, key_id, timestamp }, publicKey) {
  if (version !== "4" || !publicKey || trustedAuthorities[key_id] !== publicKey ||
      list.profile !== "QRedAccountAttestation") return null;
  const signedAt = Date.parse(timestamp);
  const matches = list.issuers.filter(issuer =>
    issuer.credentialTypes.length === 1 && issuer.credentialTypes[0] === list.profile &&
    covers(issuer, signedAt) && issuer.keys.some(key =>
      key.id === key_id && key.algorithm === "Ed25519" && key.publicKeyBase64Url === publicKey && covers(key, signedAt)));
  if (matches.length !== 1) return null;
  const { id, organization, domain } = matches[0];
  return { id, organization, domain };
}

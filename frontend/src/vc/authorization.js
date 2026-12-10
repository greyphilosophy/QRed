import { freshness } from "../registry/protocol.js";

function inWindow(record, time) {
  return Date.parse(record.effectiveAt) <= time && time < Date.parse(record.expiresAt);
}

function authorizationReason(result, record, information, now) {
  if (information !== "current") return information;
  if (!record) return "unknown";
  if (record.state === "revoked" || record.state === "suspended") return record.state;
  if (record.state !== "active") return "unavailable";
  const { proofValid, keyId, publicKeyMultibase, created, from, until } = result;
  const key = record.keys.find(entry => entry.id === keyId);
  if (!key) return "key";
  if (proofValid !== true) return "unchecked";
  if (key.publicKeyMultibase !== publicKeyMultibase) return "key";
  if (key.state === "revoked") return "key-revoked";
  if (!record.credentialTypes.includes(result.credentialType)) return "type";
  if (!(from <= now && created <= now && now < until)) return "credential-dates";
  if (!inWindow(record, created) || !inWindow(record, now) || !inWindow(key, created)) return "dates";
  if (key.state === "retired") return "retired";
  if (key.state !== "active" || !inWindow(key, now)) return "dates";
  return "authorized";
}

export function assessIssuer(result, snapshot, now = Date.now()) {
  const information = freshness(snapshot, now);
  const record = information === "unavailable" ? undefined :
    snapshot.issuers.find(entry => entry.id === result.issuer);
  const reason = authorizationReason(result, record, information, now);
  return {
    recognized: Boolean(record), organization: record?.organization, issuerState: record?.state,
    reason, issuerTrusted: reason === "authorized",
  };
}

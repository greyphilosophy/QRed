import { registryClock } from "../registry/clock.js";
import { freshness } from "../registry/protocol.js";

function inWindow(record, time, uncertainty = 0) {
  return Date.parse(record.effectiveAt) <= time && time + uncertainty < Date.parse(record.expiresAt);
}

function authorizationReason(result, record, information, now, uncertainty) {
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
  if (!(from <= now && created <= now && now + uncertainty < until)) return "credential-dates";
  if (!inWindow(record, created) || !inWindow(record, now, uncertainty) || !inWindow(key, created)) return "dates";
  if (key.state === "retired") return "retired";
  if (key.state !== "active" || !inWindow(key, now, uncertainty)) return "dates";
  return "authorized";
}

export function assessIssuer(result, snapshot, localTime = Date.now()) {
  const { now, uncertainty } = snapshot?.schema === 2 ? registryClock(snapshot) : { now: localTime, uncertainty: 0 };
  const information = freshness(snapshot, now);
  const record = information === "unavailable" ? undefined :
    snapshot.issuers.find(entry => entry.id === result.issuer);
  const reason = authorizationReason(result, record, information, now, uncertainty);
  const listed = information === "stale" && snapshot.schema === 2 && record?.state === "active" &&
    result.proofValid === true && record.credentialTypes.includes(result.credentialType) &&
    inWindow(record, result.created) && record.keys.some(key => key.id === result.keyId &&
      key.publicKeyMultibase === result.publicKeyMultibase && key.state === "active" && inWindow(key, result.created));
  return {
    recognized: Boolean(record), organization: record?.organization, issuerState: record?.state,
    reason: listed ? "listed" : reason, issuerTrusted: reason === "authorized",
  };
}

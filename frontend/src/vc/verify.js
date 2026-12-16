import { withStatus } from "./verifiedStatus.js";
import { statusEntries } from "./statusEntries.js";
import { checkProof } from "./checkProof.js";
import { decodeBarcode } from "./credentialBarcode.js";
export { verifyLicenseCredential } from "./verifyLicense.js";
import { readProfile } from "./birthProfile.js";
import { registryClock } from "../registry/clock.js";
import { getRegistrySnapshot } from "../registry/sync.js";
import { assessIssuer } from "./authorization.js";
import { issuerKey } from "./issuerKey.js";

export async function verifyBirthCredential(text, snapshot = getRegistrySnapshot(), externalKeys) {
  const credential = await decodeBarcode(text);
  const profile = readProfile(credential);
  const entries = statusEntries(credential.credentialStatus);
  const { issuer, proof: { verificationMethod: keyId } } = credential;
  const publicKeyMultibase = await issuerKey(issuer, keyId, snapshot, externalKeys);
  if (!publicKeyMultibase) return { proofValid: null, issuer, keyId };
  if (!await checkProof(credential, publicKeyMultibase)) return { proofValid: false };
  const { now } = registryClock(snapshot);
  const notYetValid = now < profile.from || now < profile.created;
  const expired = now >= profile.until;
  const result = { proofValid: true, issuer, keyId, publicKeyMultibase,
    notYetValid, expired, ...profile };
  return withStatus({ ...result, ...assessIssuer(result, snapshot, now) }, entries);
}

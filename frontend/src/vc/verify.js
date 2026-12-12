import { checkProof } from "./checkProof.js";
import { decodeBarcode } from "./credentialBarcode.js";
export { verifyLicenseCredential } from "./verifyLicense.js";
import { readBirthProfile } from "./birthProfile.js";
import { registryClock } from "../registry/clock.js";
import { getRegistrySnapshot } from "../registry/sync.js";
import { assessIssuer } from "./authorization.js";

export async function verifyBirthCredential(text, snapshot = getRegistrySnapshot()) {
  const credential = await decodeBarcode(text);
  const profile = readBirthProfile(credential);
  const { issuer, proof: { verificationMethod: keyId } } = credential;
  const publicKeyMultibase = keyId.startsWith("did:key:") ? keyId.slice("did:key:".length) :
    snapshot?.issuers.find(entry => entry.id === issuer)?.keys.find(key => key.id === keyId)?.publicKeyMultibase;
  if (!publicKeyMultibase) return { proofValid: null, issuer, keyId };
  if (!await checkProof(credential, publicKeyMultibase)) return { proofValid: false };
  const { now } = registryClock(snapshot);
  const notYetValid = now < profile.from || now < profile.created;
  const expired = now >= profile.until;
  const result = { proofValid: true, status: "unavailable", issuer, keyId, publicKeyMultibase,
    credentialType: credential.type[1], notYetValid, expired, ...profile };
  return { ...result, ...assessIssuer(result, snapshot, now) };
}

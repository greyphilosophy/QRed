import { computeKeyId } from "../sealSignature.js";
import { isLocalSealVersion, signatureAlgorithm } from "../signatureProfile.js";

export const P256 = "P-256";

// The fingerprint is scoped to the format. Native seals use an eight-byte key
// ID. W3C proofs use the full multibase P-256 key once it is available.
export function sealKeyReference(page) {
  if (!isLocalSealVersion(page?.version) || !page.key_id) return null;
  const [issuer, fragment] = page.issuer_did?.split("#") ?? [];
  return {
    format: "qred", issuer: issuer ?? null, verificationMethod: fragment ? page.issuer_did : null,
    algorithm: signatureAlgorithm(page.version), fingerprint: page.key_id,
  };
}

export function credentialKeyReference({ issuer, keyId, publicKeyMultibase }) {
  const embedded = keyId?.startsWith("did:key:") ? keyId.slice(8).split("#")[0] : null;
  return {
    format: "w3c", issuer, verificationMethod: keyId, algorithm: P256,
    fingerprint: publicKeyMultibase ?? embedded,
  };
}

export async function matchesFingerprint(reference, publicKey, digest) {
  if (reference.format === "qred") return await computeKeyId(publicKey, digest) === reference.fingerprint;
  return reference.format === "w3c" && reference.fingerprint === publicKey;
}

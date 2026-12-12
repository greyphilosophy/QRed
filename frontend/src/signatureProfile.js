// The record version fixes one signature algorithm, including its wire size.
// Version 5 is a transport for page records and has no signature of its own.
export const ML_DSA_65 = "ML-DSA-65";
export const ED25519 = "Ed25519";

export function isLocalSealVersion(version) {
  return version === "3" || version === "6";
}

export function localSealVersion(algorithm) {
  if (algorithm === ED25519) return "3";
  if (algorithm === ML_DSA_65) return "6";
  throw new Error("Unsupported local signature algorithm");
}

export function signatureAlgorithm(version) {
  if (version === "3" || version === "4") return ED25519;
  if (version === "6") return ML_DSA_65;
  throw new Error("Unsupported signature version");
}

export function signatureBytes(version) {
  return signatureAlgorithm(version) === ML_DSA_65 ? 3309 : 64;
}

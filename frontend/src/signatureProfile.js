// The record version fixes one signature algorithm, including its wire size.
// Version 5 is a transport for page records and has no signature of its own.
export const ML_DSA_44 = "ML-DSA-44";
export const ML_DSA_65 = "ML-DSA-65";
export const ED25519 = "Ed25519";

export const FALCON_MRM_1024 = "FALCON-MRM-1024";
export const MRM_SIGNATURE_BYTES = 2479;
export const MRM_RECOVERY_BYTES = 1633;

const localProfiles = new Map([
  ["3", { algorithm: ED25519, bytes: 64 }],
  ["6", { algorithm: ML_DSA_65, bytes: 3309 }],
  ["7", { algorithm: ML_DSA_44, bytes: 2420 }],
  ["8", { algorithm: FALCON_MRM_1024, bytes: MRM_SIGNATURE_BYTES }],
]);

export function isLocalSealVersion(version) {
  return localProfiles.has(version);
}

export function localSealVersion(algorithm) {
  for (const [version, profile] of localProfiles) {
    if (profile.algorithm === algorithm) return version;
  }
  throw new Error("Unsupported local signature algorithm");
}

function profileFor(version) {
  const profile = localProfiles.get(version === "4" ? "3" : version);
  if (!profile) throw new Error("Unsupported signature version");
  return profile;
}

export function signatureAlgorithm(version) {
  return profileFor(version).algorithm;
}

export function signatureBytes(version) {
  return profileFor(version).bytes;
}

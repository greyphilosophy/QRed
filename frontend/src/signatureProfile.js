// The record version fixes one signature algorithm, including its wire size.
// Version 5 is a transport for page records and has no signature of its own.
export const ML_DSA_44 = "ML-DSA-44";
export const ML_DSA_65 = "ML-DSA-65";
export const ED25519 = "Ed25519";
export const ECDSA_P256 = "ECDSA-P256";

export const FALCON_MRM_1024 = "FALCON-MRM-1024";
export const FALCON_MRM_512 = "FALCON-MRM-512";

const mrmProfiles = new Map([
  [FALCON_MRM_1024, Object.freeze({ algorithm: FALCON_MRM_1024, bytes: 2479, recovery: 1633,
    n: 1024, lambda: 38, gamma: 24, logn: 10, publicKey: 1793, secretKey: 2305, seed: 48 })],
  [FALCON_MRM_512, Object.freeze({ algorithm: FALCON_MRM_512, bytes: 1251, recovery: 811,
    n: 512, lambda: 19, gamma: 15, logn: 9, publicKey: 897, secretKey: 1281 })],
]);
export const mrmAlgorithms = Object.freeze([...mrmProfiles.keys()]);
export const mrmProfile = algorithm => mrmProfiles.get(algorithm);

const localProfiles = new Map([
  ["3", { algorithm: ED25519, bytes: 64 }],
  ["6", { algorithm: ML_DSA_65, bytes: 3309 }],
  ["7", { algorithm: ML_DSA_44, bytes: 2420 }],
  ["8", mrmProfile(FALCON_MRM_1024)],
  ["9", mrmProfile(FALCON_MRM_512)],
  ["A", { algorithm: ECDSA_P256, bytes: 64 }],
]);

export function requiresSeparateKey(algorithm) {
  return algorithm === ECDSA_P256 || mrmProfiles.has(algorithm);
}

export function recoveryBytes(version) {
  return localProfiles.get(version)?.recovery ?? 0;
}

export function isLocalSealVersion(version) {
  return localProfiles.has(version);
}

export function localSealVersion(algorithm) {
  for (const [version, profile] of localProfiles) {
    if (profile.algorithm === algorithm) return version;
  }
  throw new Error("Unsupported local signature algorithm");
}

export function isPageVersion(version) {
  return version === "B" || version === "4" || isLocalSealVersion(version);
}

const walletProfile = Object.freeze({ algorithm: "Ethereum EIP-712", bytes: 65 });
function profileFor(version) {
  if (version === "B") return walletProfile;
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

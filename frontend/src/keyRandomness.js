import { LocalCryptoUnavailable } from "./localCryptoError.js";

export const requireValidatedMlDsa = (import.meta.env?.VITE_QRED_ML_DSA_POLICY ?? "auto") !== "auto";
export const importOnly = requireValidatedMlDsa || (import.meta.env?.VITE_QRED_KEY_POLICY ?? "generate") !== "generate";

export function requireKeyGeneration() {
  if (importOnly) throw new LocalCryptoUnavailable(
    "Open an existing private key. This installation disables key generation and has no FIPS 140-3 validation.");
}

export function freshRandomBytes(length, mask) {
  if (mask !== undefined && (!(mask instanceof Uint8Array) || mask.length !== length)) {
    throw new LocalCryptoUnavailable("Invalid supplemental input.");
  }
  const bytes = new Uint8Array(length);
  try {
    if (globalThis.crypto.getRandomValues(bytes) !== bytes || bytes.length !== length ||
        bytes.reduce((bits, byte) => bits | byte, 0) === 0) throw new Error();
    if (mask) {
      for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i];
      if (bytes.reduce((bits, byte) => bits | byte, 0) === 0) throw new Error();
    }
    return bytes;
  } catch {
    if (bytes.byteLength) bytes.fill(0);
    throw new LocalCryptoUnavailable("Secure randomness is unavailable. Try again in a supported browser.");
  }
}

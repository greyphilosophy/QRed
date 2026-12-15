import { decodeFixedBase64 } from "../../../src/attestation.js";
import { LocalCryptoUnavailable } from "../../../src/localCryptoError.js";

const provider = document.currentScript.provider;
export const localEvaluation = Object.freeze(["3"]);
export const mlDsaRestriction = "Only Ed25519 verification is available.";

export function decodeSigningKey(value, kind) {
  if (kind !== "public") throw new LocalCryptoUnavailable();
  return decodeFixedBase64(value, 32);
}

export const verifyAsync = (...args) => provider.verifyAsync(...args);
export const sha256 = input => provider.sha256(input);
export async function verifySignature(signature, message, key, version) {
  if (version !== "3" || signature.length !== 64) throw new LocalCryptoUnavailable();
  return provider.verifyAsync(signature, message, decodeSigningKey(key, "public"));
}

export function withLocalSigner() { throw new LocalCryptoUnavailable(); }

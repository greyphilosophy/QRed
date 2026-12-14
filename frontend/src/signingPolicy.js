import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { localEvaluation } from "./localCrypto.js";
import { importOnly } from "./keyRandomness.js";

export const localSigningOnly = importOnly || !!localEvaluation;

export function requireAccountSigning() {
  if (localSigningOnly) throw new LocalCryptoUnavailable("Account sealing is unavailable in this installation.");
}

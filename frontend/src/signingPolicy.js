import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { localEvaluation } from "./localCrypto.js";

export const localSigningOnly = !!localEvaluation;

export function requireAccountSigning() {
  if (localSigningOnly) throw new LocalCryptoUnavailable("Account sealing is unavailable in this evaluation.");
}

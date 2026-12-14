export { getPublicKeyAsync, keygenAsync, signAsync, verifyAsync } from "@noble/ed25519";

export const localEvaluation = false;

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

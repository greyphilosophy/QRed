import { getPublicKeyAsync } from "@noble/ed25519";
import { freshRandomBytes, requireKeyGeneration } from "./keyRandomness.js";

export { getPublicKeyAsync, signAsync, verifyAsync } from "@noble/ed25519";

export async function keygenAsync() {
  requireKeyGeneration();
  const secretKey = freshRandomBytes(32);
  try { return { secretKey, publicKey: await getPublicKeyAsync(secretKey) }; }
  catch (error) { secretKey.fill(0); throw error; }
}

export const localEvaluation = false;

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

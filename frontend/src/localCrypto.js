import * as standard from "@noble/ed25519";
import { freshRandomBytes } from "./keyRandomness.js";
import { restricted } from "./restricted/profile.js";
import * as moduleProvider from "./restricted/module.js";

const provider = restricted ? moduleProvider : standard;
export const { getPublicKeyAsync, signAsync, verifyAsync } = provider;
export const localEvaluation = restricted ? Object.freeze(["3", "4"]) : false;

export async function keygenAsync() {
  if (restricted) return moduleProvider.keygenAsync();
  const secretKey = freshRandomBytes(32);
  try { return { secretKey, publicKey: await getPublicKeyAsync(secretKey) }; }
  catch (error) { secretKey.fill(0); throw error; }
}

export async function sha256(bytes) {
  if (restricted) return moduleProvider.sha256(bytes);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

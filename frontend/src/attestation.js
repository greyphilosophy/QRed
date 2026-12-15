import { concatenate, decodeBase64Url, encodeBase64Url, hexToBytes, sha256, signedContentBytes } from "./byteCodec.js";
import { encodeMetadata } from "./sealFormat.js";
import { encodeIdentity } from "./identityCodec.js";

export { decodeIdentity, encodeIdentity, MAX_ENCODED_IDENTITY_BYTES } from "./identityCodec.js";

export const MAX_ATTESTATION_PAGES = 100;
const COMMITMENT_DOMAIN = new TextEncoder().encode("QRed page commitment v2\0");
const SIGNATURE_DOMAIN = new TextEncoder().encode("QRed Google document attestation v1\0");
const ACCOUNT_SIGNATURE_DOMAIN = new TextEncoder().encode("QRed account document attestation v1\0");

export async function pageCommitment(metadata, content, { digest = sha256 } = {}) {
  // The server receives this deterministic SHA-256 commitment, but never
  // receives the page text, visual evidence, or raw complete-document root.
  // Because it is not salted, a server operator could test guessed content
  // or correlate identical single-page documents across signing sessions.
  // The authenticated identity and authoritative timestamp are signed later.
  const context = encodeMetadata({ ...metadata, version: "4", timestamp: "1970-01-01T00:00:00.000Z", key_id: "0000000000000000" });
  // The QRS4 context starts its optional page index/count/root at byte 15.
  // Dropping bytes 1..14 removes ONLY the server-issued timestamp/key ID.
  return digest(concatenate([COMMITMENT_DOMAIN, context.subarray(0, 1), context.subarray(15), signedContentBytes(content)]));
}

export function attestationMessage({ timestamp, key_id, identity }, commitment) {
  if (!(commitment instanceof Uint8Array) || commitment.length !== 32) throw new Error("Invalid page commitment");
  const time = new Uint8Array(8);
  const milliseconds = Date.parse(timestamp);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw new Error("Invalid attestation timestamp");
  new DataView(time.buffer).setBigUint64(0, BigInt(milliseconds));
  // Keep the original domain for already issued Google attestations.
  const domain = identity?.provider === "google" ? SIGNATURE_DOMAIN : ACCOUNT_SIGNATURE_DOMAIN;
  return concatenate([domain, time, hexToBytes(key_id, 8), encodeIdentity(identity), commitment]);
}

export function decodeFixedBase64(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid encoded value");
  const bytes = decodeBase64Url(value);
  if (bytes.length !== length || encodeBase64Url(bytes) !== value) throw new Error("Invalid encoded value");
  return bytes;
}

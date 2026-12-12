import { bytesToHex, sha256 } from "../byteCodec.js";

export const MAX_BYTES = 2 * 1024 * 1024;
export const LIST_PATH = "/registry/issuers.jws";
export const CHECK_PATH = "/api/registry/freshness";
export const NONCE_HEADER = "X-QRed-Nonce";
export const fingerprint = async bytes => bytesToHex(await sha256(bytes));

export async function readBounded(response, limit) {
  if (response.status !== 200 || response.redirected || Number(response.headers.get("Content-Length")) > limit) {
    response.body?.cancel().catch(() => {});
    throw new Error("Registry download failed");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        reader.cancel().catch(() => {});
        throw new Error("Oversized registry");
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally { reader.releaseLock(); }
  return bytes.subarray(0, size);
}

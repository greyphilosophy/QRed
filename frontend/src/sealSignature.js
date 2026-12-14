import { bytesToHex, sha256 } from "./sealFormat.js";
import { decodeSigningKey } from "./signingKeys.js";

export { encodeBase64Url, decodeBase64Url, sealSignatureMessage } from "./sealFormat.js";

export async function computeKeyId(publicKey) {
  const bytes = decodeSigningKey(publicKey, "public");
  return bytesToHex((await sha256(bytes)).subarray(0, 8));
}

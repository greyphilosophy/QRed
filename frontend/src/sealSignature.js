import { bytesToHex, concatenate, encodeMetadata, sha256, signedContentBytes, utf8 } from "./sealFormat.js";
import { isLocalSealVersion } from "./signatureProfile.js";
import { decodeSigningKey } from "./signingKeys.js";

export { encodeBase64Url, decodeBase64Url } from "./sealFormat.js";

// The signature domain binds the local version and its algorithm. Compression
// and chunk boundaries are transport details outside the signed page body.
export function sealSignatureMessage(metadata, content) {
  const version = metadata.version ?? "3";
  if (!isLocalSealVersion(version)) throw new Error("Unsupported local signature version");
  return concatenate([utf8.encode(`QRed signed document v${version}\0`), encodeMetadata(metadata), signedContentBytes(content)]);
}

export async function computeKeyId(publicKey) {
  const bytes = decodeSigningKey(publicKey, "public");
  return bytesToHex((await sha256(bytes)).subarray(0, 8));
}

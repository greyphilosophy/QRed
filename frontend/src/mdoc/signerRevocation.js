import { bytesToHex, decodeBase64Url, sha256 } from "../byteCodec.js";
import { signerLists } from "./mobileTrustData.js";

export class RevokedSignerError extends Error {
  constructor(revocation) {
    super("Revoked mdoc signer certificate");
    this.revocation = revocation;
  }
}

export async function signerRevocation(authority, serialBytes, now) {
  const digest = bytesToHex(await sha256(decodeBase64Url(authority.certificate)));
  const lists = signerLists.filter(row => row.issuerSha256 === digest &&
    (authority.issuerId === undefined || row.issuerId === authority.issuerId));
  if (lists.length !== 1) return;
  const [{ issuer, source, thisUpdate, nextUpdate, serials }] = lists;
  const serial = bytesToHex(serialBytes).replace(/^0+(?=.)/, "");
  const listed = serials.includes(serial);
  const status = listed ? "revoked" : now < Date.parse(thisUpdate) ? "future" :
    now < Date.parse(nextUpdate) ? "unlisted" : "stale";
  return { status, issuer, source, thisUpdate, nextUpdate };
}

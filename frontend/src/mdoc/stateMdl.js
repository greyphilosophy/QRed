import { bytesToHex, decodeBase64Url, sha256 } from "../byteCodec.js";
import { stateAuthorities } from "./mobileTrustData.js";
import { isUsMobileLicense, referencedCertificate, universalVerifyCandidates } from "./universalVerify.js";

const publishers = new Map([
  ["US-CO", ["Colorado Department of Revenue", "https://dmv.colorado.gov/applewallet"]],
  ["US-GA", ["Georgia Department of Driver Services", "https://dds.georgia.gov/georgia-licenses-ids-and-permits/ga-digital-id"]],
]);

export async function stateCertificate(row) {
  const publisher = publishers.get(row.province);
  if (!publisher || publisher[0] !== row.issuer || publisher[1] !== row.source) return null;
  const body = row.certificateRef === "universal-verify/trust-list.json" ? referencedCertificate(row) : row.certificate;
  if (typeof body !== "string" || body.length > 16 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
  try {
    return bytesToHex(await sha256(decodeBase64Url(body))) === row.sha256 ? body : null;
  } catch {
    return null;
  }
}

export async function publicMdlCandidates(scope) {
  if (!isUsMobileLicense(scope)) return [];
  const listed = universalVerifyCandidates(scope);
  const state = stateAuthorities.find(row => row.province === scope.province);
  if (!state) return listed;
  const certificate = await stateCertificate(state);
  if (!certificate) return listed;
  const { issuer, issuerId, checkedAt, publishedMonth, source } = state;
  const direct = { issuer, issuerId, certificate,
    issuerSource: { provider: issuer, checkedAt, publishedMonth, source, sha256: state.sha256 } };
  return [direct, ...listed.filter(entry => entry.certificate !== certificate)];
}

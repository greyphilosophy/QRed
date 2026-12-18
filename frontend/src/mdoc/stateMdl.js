import { bytesToHex, decodeBase64Url, sha256 } from "../byteCodec.js";
import { stateAuthorities } from "./mobileTrustData.js";
import { isUsMobileLicense, referencedCertificate, universalVerifyCandidates } from "./universalVerify.js";

const publishers = new Map([
  ["US-CO", ["Colorado Department of Revenue", "https://dmv.colorado.gov/applewallet"]],
  ["US-GA", ["Georgia Department of Driver Services", "https://dds.georgia.gov/georgia-licenses-ids-and-permits/ga-digital-id"]],
  ["US-IL", ["Illinois Secretary of State", "https://www.ilsos.gov/departments/drivers/mobile-id/support.html"]],
  ["US-MT", ["Montana Department of Justice", "https://mvdmt.gov/mobile-id/id-in-apple-wallet/"]],
  ["US-NM", ["New Mexico Taxation and Revenue Department", "https://www.mvd.newmexico.gov/nm-drivers-licenses-ids/new-mexico-mobile-id/"]],
  ["US-OH", ["Ohio Department of Public Safety", "https://bmvonline.dps.ohio.gov/home/Certificate"]],
  ["US-PR", ["PR Department of Transportation and Public Works", "https://www.idmovil.pr.gov/"]],
]);

export const manualPublications = Object.freeze(["US-IL", "US-MT"]);

export const illinoisRootPin = "0c8a14f9741dd8e2faaaa2ebd755d97ba6c342cdc28acc6232b61bbbcb0ea20e";

export const paddedUsagePins = Object.freeze({
  "US-OH": "0d3985a06928690e240320838ea1d3b8bac183888254cc9fe25671c8f9ab4760",
  "US-PR": "ded9020bea46090c7540724a69fbb50e814d5ea45333dfe1a78a3cd2a7f27270",
});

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

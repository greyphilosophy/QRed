import { trustList, trustRelease } from "./mobileTrustData.js";

const namespace = "org.iso.18013.5.1";
const authorities = new Map([
  ["US-AZ", ["Arizona Department of Transportation", "azmvdnow.gov"]],
  ["US-AR", ["Arkansas Department of Finance and Administration", "www.dfa.arkansas.gov"]],
  ["US-CA", ["California Department of Motor Vehicles", "www.dmv.ca.gov"]],
  ["US-GA", ["Georgia Department of Driver Services", "dds.georgia.gov"]],
  ["US-HI", ["Hawaii Department of Transportation", "hidot.hawaii.gov"]],
  ["US-MT", ["Montana Department of Justice", "mvdmt.gov"]],
  ["US-NM", ["New Mexico Taxation and Revenue Department", "www.mvd.newmexico.gov"]],
  ["US-ND", ["North Dakota Department of Transportation", "www.dot.nd.gov"]],
  ["US-OK", ["Service Oklahoma", "oklahoma.gov"]],
  ["US-VA", ["VA mID IACA-A", "www.dmv.virginia.gov", "Virginia (VA mID IACA-A)"]],
  ["US-WV", ["WV", "dmv.wv.gov", "West Virginia (WV)"]],
]);

export function isUsMobileLicense({ country, docType, namespaces }) {
  return country === "US" && docType === namespace + ".mDL"
    && namespaces.length === 1 && namespaces[0] === namespace;
}

function singleCertificate(entry, name) {
  if (entry?.entity_type !== "government" || entry.name !== name
      || !Array.isArray(entry.certificates) || entry.certificates.length !== 1) return null;
  const pem = entry.certificates[0];
  if (pem?.format !== "pem" || typeof pem.data !== "string" || pem.data.length > 16 * 1024) return null;
  const match = /^-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/\r\n]+={0,2})\r?\n-----END CERTIFICATE-----\s*$/.exec(pem.data);
  return match ? { certificate: match[1].replace(/[\r\n]/g, ""), source: pem.source } : null;
}

export function referencedCertificate({ issuerId, issuer }) {
  if (!Array.isArray(trustList) || trustList.length > 64) return null;
  const records = trustList.filter(row => row?.issuer_id === issuerId);
  return records.length === 1 ? singleCertificate(records[0], issuer)?.certificate : null;
}

// The upstream list identifies authorities. QRed defines their permitted disclosure scope.
export function universalVerifyCandidates(scope) {
  const authority = authorities.get(scope.province);
  if (!isUsMobileLicense(scope) || !authority || !Array.isArray(trustList) || trustList.length > 64) return [];
  const [name, host, issuer = name] = authority;
  const { version, publishedAt, checkedAt } = trustRelease;
  const candidates = [];
  for (const entry of trustList) {
    const item = singleCertificate(entry, name);
    if (typeof item?.source !== "string" || !item.source.startsWith("https://" + host + "/")
        || !/^[!-~]{1,512}$/.test(item.source)) continue;
    candidates.push({
      issuer, certificate: item.certificate, issuerId: entry.issuer_id,
      issuerSource: { provider: "Universal Verify", version, publishedAt, checkedAt, source: item.source },
    });
  }
  return candidates;
}

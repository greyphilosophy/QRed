import { bytesEqual, bytesToHex, decodeBase64Url, encodeBase64Url, sha256, strictUtf8 } from "../byteCodec.js";
import { hasUsage, parseAuthorityCertificate, parseCertificate, qualifies, subjectAttribute } from "../mdoc/certificates.js";
import { signerRevocation } from "../mdoc/signerRevocation.js";
import { requireLicense as check } from "./aamva.js";
import { recoveredKeys } from "./barcodeKeys.js";
import authorities from "./barcodeAuthorities.json" with { type: "json" };

const maxFile = 24 * 1024;
const signerPurpose = "1.3.6.1.4.1.66845.3";
const province = "2.5.4.8";
const country = "2.5.4.6";
const day = 86400000;

function extension(extensions, id) {
  const item = extensions.get(id);
  check(item && !item.critical && item.parsedValue);
  return item.parsedValue;
}

async function keyIdentifier({ cert, extensions }) {
  const serial = cert.serialNumber.valueBlock.valueHexView;
  check(serial.length > 0 && serial.length <= 20 && serial[0] < 128 && serial.some(Boolean));
  check(subjectAttribute(cert, "2.5.4.3"));
  const point = cert.subjectPublicKeyInfo.subjectPublicKey.valueBlock.valueHexView;
  check(point[0] === 4);
  const ski = extension(extensions, "2.5.29.14").valueBlock.valueHexView;
  check(bytesEqual(ski, new Uint8Array(await crypto.subtle.digest("SHA-1", point))));
  return ski;
}

function crlSources(extensions) {
  const { distributionPoints } = extension(extensions, "2.5.29.31");
  check(distributionPoints.length > 0);
  return distributionPoints.map(point => {
    const names = point.distributionPoint;
    check(!point.reasons && !point.cRLIssuer && Array.isArray(names) && names.length === 1 &&
      names[0].type === 6 && /^https?:\/\//.test(names[0].value));
    return names[0].value;
  });
}

async function checkPair(rootBytes, signerBytes, scope, matches, now) {
  const root = await parseAuthorityCertificate(rootBytes);
  const signer = parseCertificate(signerBytes);
  const { cert, extensions } = signer;
  check(root && !root.cert.subject.isEqual(cert.subject));
  const rootName = new Uint8Array(root.cert.subject.valueBeforeDecode);
  check(bytesEqual(rootName, new Uint8Array(root.cert.issuer.valueBeforeDecode)) &&
    bytesEqual(rootName, new Uint8Array(cert.issuer.valueBeforeDecode)));
  const region = subjectAttribute(root.cert, province);
  check(/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(region) && region.slice(0, 2) === subjectAttribute(root.cert, country));
  check(region === subjectAttribute(cert, province) && (!scope || scope === region));
  const maxDate = new Date(root.cert.notBefore.value);
  maxDate.setUTCFullYear(maxDate.getUTCFullYear() + 20);
  check(root.cert.notAfter.value <= maxDate && cert.notAfter.value - cert.notBefore.value <= 1095 * day);
  check(extension(root.extensions, "2.5.29.18").altNames.some(name => [1, 6].includes(name.type)));
  crlSources(root.extensions);
  const sources = crlSources(extensions);
  const ski = await keyIdentifier(root);
  check(!bytesEqual(ski, await keyIdentifier(signer)));
  check(bytesEqual(ski, extension(extensions, "2.5.29.35").keyIdentifier.valueBlock.valueHexView));
  const purposes = extension(extensions, "2.5.29.37").keyPurposes;
  check(purposes.length === 1 && purposes[0] === signerPurpose && hasUsage(extensions, 0x80));
  const basic = extensions.get("2.5.29.19");
  check(!basic || (basic.parsedValue?.cA === false && basic.parsedValue.pathLenConstraint === undefined));
  const jwk = cert.subjectPublicKeyInfo.toJSON();
  check(jwk.kty === "EC" && jwk.crv === "P-256" && cert.signature.algorithmId === "1.2.840.10045.4.3.2");
  check(await qualifies(root, cert, { signed: now, now }));
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!await matches(key)) return null;
  const rootDigest = bytesToHex(await sha256(rootBytes));
  const revocation = await signerRevocation({ certificate: encodeBase64Url(rootBytes) }, cert.serialNumber.valueBlock.valueHexView, now);
  return { region, rootDigest, keyId: bytesToHex(await sha256(signerBytes)),
    until: Math.min(root.cert.notAfter.value, cert.notAfter.value),
    revoked: revocation?.status === "revoked",
    checkedAt: revocation?.status === "unlisted" && sources.includes(revocation.source) ? revocation.thisUpdate : undefined };
}

async function readPublicFile(file) {
  check(file.size > 0 && file.size <= maxFile);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x30) return bytes;
  const pem = /^-----BEGIN CERTIFICATE-----\s+([a-zA-Z0-9+/=\r\n]+)\s+-----END CERTIFICATE-----$/.exec(strictUtf8.decode(bytes).trim());
  check(pem);
  return decodeBase64Url(pem[1]);
}

export async function verifyBarcodeChain(iin, matches, files) {
  const now = Date.now();
  const state = recoveredKeys[iin]?.state;
  const scope = state && "US-" + state;
  if (files) {
    check(files.length === 2);
    const pair = await Promise.all(files.map(readPublicFile));
    if (!parseCertificate(pair[0]).extensions.get("2.5.29.19")?.parsedValue?.cA) pair.reverse();
    const checked = await checkPair(...pair, scope, matches, now);
    return checked && { ...checked, issuer: checked.region, issuerTrusted: false, supplied: true };
  }
  const candidates = authorities.filter(item => item.iin === iin);
  if (!candidates.length) return null;
  check(candidates.length <= 64);
  const verified = [];
  for (const { issuer, jurisdiction, root, signer } of candidates) {
    try {
      check(issuer && jurisdiction && (!scope || jurisdiction === scope) && root.length <= maxFile && signer.length <= maxFile);
      const checked = await checkPair(decodeBase64Url(root), decodeBase64Url(signer), jurisdiction, matches, now);
      if (checked) verified.push({ ...checked, issuer, issuerTrusted: true });
    } catch {
      continue;
    }
  }
  if (verified.some(item => item.revoked)) return { revoked: true };
  return verified.length === 1 ? verified[0] : { mismatch: true };
}

import { annexDSigner } from "../verifier/testSigners.js";
import { fromBER } from "asn1js";
import { BasicConstraints, Certificate, CertificateChainValidationEngine } from "pkijs";
import { bytesToHex, decodeBase64Url, encodeBase64Url, sha256 } from "../byteCodec.js";
import installedAnchors from "./trustAnchors.json" with { type: "json" };
import { illinoisRootPin, paddedUsagePins, publicMdlCandidates } from "./stateMdl.js";
import { signerRevocation } from "./signerRevocation.js";

const MAX_CERTIFICATE_BYTES = 16 * 1024;
const KEY_USAGE = "2.5.29.15";
const BASIC_CONSTRAINTS = "2.5.29.19";
const SUBJECT_KEY_IDENTIFIER = "2.5.29.14";
const EXTENDED_KEY_USAGE = "2.5.29.37";
const MDL_DOCUMENT_SIGNING = "1.0.18013.5.1.2";
const COUNTRY = "2.5.4.6";
const PROVINCE = "2.5.4.8";
const certificateSignatures = new Set(["1.2.840.10045.4.3.2", "1.2.840.10045.4.3.3", "1.2.840.10045.4.3.4"]);
const supportedCritical = new Set([KEY_USAGE, BASIC_CONSTRAINTS, EXTENDED_KEY_USAGE]);

function requireCertificate(condition) {
  if (!condition) throw new Error("Unsupported or invalid mdoc certificate");
}

export function parseCertificate(bytes) {
  requireCertificate(ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1
    && bytes.byteLength > 0 && bytes.byteLength <= MAX_CERTIFICATE_BYTES);
  const asn = fromBER(bytes, { encodingRules: "DER", maxDepth: 24, maxNodes: 1024 });
  requireCertificate(asn.offset === bytes.byteLength);
  const cert = new Certificate({ schema: asn.result });
  requireCertificate(cert.version === 2 && cert.signature.isEqual(cert.signatureAlgorithm)
    && certificateSignatures.has(cert.signatureAlgorithm.algorithmId)
    && cert.signatureAlgorithm.algorithmParams === undefined);
  const extensions = new Map();
  for (const ext of cert.extensions ?? []) {
    requireCertificate(!extensions.has(ext.extnID) && (!ext.critical || supportedCritical.has(ext.extnID)));
    extensions.set(ext.extnID, ext);
  }
  return { cert, extensions };
}

export function hasUsage(extensions, expected) {
  const usage = extensions.get(KEY_USAGE);
  const bytes = usage?.parsedValue?.valueBlock?.valueHexView;
  return usage?.critical && bytes?.length === 1 && bytes[0] === expected;
}

function hasMdlSigningPurpose(extensions, critical) {
  const purpose = extensions.get(EXTENDED_KEY_USAGE);
  return purpose?.critical === critical && purpose.parsedValue?.keyPurposes?.length === 1
    && purpose.parsedValue.keyPurposes[0] === MDL_DOCUMENT_SIGNING;
}

function validAt(cert, time) {
  return cert.notBefore.value.getTime() <= time && time <= cert.notAfter.value.getTime();
}

export function subjectAttribute(cert, oid) {
  const attributes = cert.subject.typesAndValues.filter(attribute => attribute.type === oid);
  requireCertificate(attributes.length <= 1);
  return attributes[0]?.value.valueBlock.value;
}

export async function parseAuthorityCertificate(bytes, publishedDigest) {
  const root = parseCertificate(bytes);
  const { cert, extensions } = root;
  const basic = extensions.get(BASIC_CONSTRAINTS);
  if (!basic?.critical || !(basic.parsedValue instanceof BasicConstraints)
      || !basic.parsedValue.cA || basic.parsedValue.pathLenConstraint !== 0
      || !cert.subject.isEqual(cert.issuer)) return null;
  if (extensions.has(EXTENDED_KEY_USAGE) && (publishedDigest !== illinoisRootPin
      || subjectAttribute(cert, PROVINCE) !== "US-IL" || !hasMdlSigningPurpose(extensions, false)
      || bytesToHex(await sha256(bytes)) !== illinoisRootPin)) return null;
  if (hasUsage(extensions, 0x06)) return root;
  const usage = extensions.get(KEY_USAGE);
  const bits = usage?.parsedValue?.valueBlock;
  const value = bits?.valueHexView;
  const pin = paddedUsagePins[subjectAttribute(cert, PROVINCE)];
  if (!pin || publishedDigest !== pin || !usage?.critical || bits?.unusedBits !== 7
      || value?.length !== 2 || value[0] !== 0x06 || value[1] !== 0
      || bytesToHex(await sha256(bytes)) !== pin) return null;
  return root;
}

export async function qualifies({ cert }, leaf, { signed, now }) {
  if (!leaf.issuer.isEqual(cert.subject) || !validAt(cert, signed)
      || !validAt(cert, now) || !validAt(leaf, now)) return false;
  const country = subjectAttribute(cert, COUNTRY);
  const province = subjectAttribute(cert, PROVINCE);
  if (!/^[A-Z]{2}$/.test(country ?? "") || country !== subjectAttribute(leaf, COUNTRY)
      || (province !== undefined && province !== subjectAttribute(leaf, PROVINCE))) return false;
  if (!await cert.verify(cert)) return false;
  const engine = new CertificateChainValidationEngine({
    trustedCerts: [cert], certs: [leaf], checkDate: new Date(signed),
  });
  const path = await engine.verify();
  return path.result && path.certificatePath?.length === 2;
}

async function matchesRegistryRoot(candidate, leaf, timing) {
  try {
    const root = await parseAuthorityCertificate(decodeBase64Url(candidate.certificate), candidate.issuerSource?.sha256);
    if (!root) return false;
    const ski = root.extensions.get(SUBJECT_KEY_IDENTIFIER)?.parsedValue?.valueBlock?.valueHexView;
    return ski?.length > 0 && candidate.issuerId === "x509_aki:" + encodeBase64Url(ski)
      && subjectAttribute(root.cert, PROVINCE) === subjectAttribute(leaf, PROVINCE)
      && await qualifies(root, leaf, timing);
  } catch {
    return false;
  }
}

export async function checkDocumentSigner(chain, { docType, namespaces, signed, now, trustAnchors }) {
  requireCertificate(Array.isArray(chain) && chain.length === 1);
  const { cert: leaf, extensions } = parseCertificate(chain[0]);
  const basic = extensions.get(BASIC_CONSTRAINTS);
  requireCertificate(!basic || (basic.parsedValue instanceof BasicConstraints && !basic.parsedValue.cA
    && basic.parsedValue.pathLenConstraint === undefined));
  requireCertificate(hasUsage(extensions, 0x80) && hasMdlSigningPurpose(extensions, true) && validAt(leaf, signed));
  const jwk = leaf.subjectPublicKeyInfo.toJSON();
  requireCertificate(jwk.kty === "EC" && jwk.crv === "P-256");
  const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);

  const local = trustAnchors === undefined ? installedAnchors : trustAnchors;
  requireCertificate(Array.isArray(local) && local.length <= 64);
  const matches = [];
  for (const anchor of local) {
    if (anchor.docType !== docType || !Array.isArray(anchor.namespaces)
        || !namespaces.every(namespace => anchor.namespaces.includes(namespace))) continue;
    requireCertificate(typeof anchor.issuer === "string" && anchor.issuer.trim().length > 0
      && typeof anchor.certificate === "string" && anchor.certificate.length <= 4 * Math.ceil(MAX_CERTIFICATE_BYTES / 3));
    const root = await parseAuthorityCertificate(decodeBase64Url(anchor.certificate));
    if (root && await qualifies(root, leaf, { signed, now })) matches.push({ issuer: anchor.issuer, certificate: anchor.certificate });
  }
  if (trustAnchors === undefined) {
    const candidates = await publicMdlCandidates({ docType, namespaces,
      country: subjectAttribute(leaf, COUNTRY), province: subjectAttribute(leaf, PROVINCE) });
    for (const candidate of candidates) {
      if (await matchesRegistryRoot(candidate, leaf, { signed, now })) {
        const certificateSha256 = bytesToHex(await sha256(decodeBase64Url(candidate.certificate)));
        matches.push({ ...candidate, issuerSource: { ...candidate.issuerSource, certificateSha256 } });
      }
    }
  }
  const match = matches.length === 1 ? matches[0] : null;
  const revocation = match ? await signerRevocation(match, leaf.serialNumber.valueBlock.valueHexView, now) : undefined;
  const trusted = Boolean(match) && revocation?.status !== "revoked";
  const testSigner = bytesToHex(await sha256(chain[0])) === annexDSigner;
  return { publicKey, trusted, testSigner, country: subjectAttribute(leaf, COUNTRY), province: subjectAttribute(leaf, PROVINCE),
    issuer: trusted ? match.issuer : null, issuerSource: trusted ? match.issuerSource : undefined,
    revocation };
}

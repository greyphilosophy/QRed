import { caBases, caDate, caEntries, caIssuer, caKey, caMethod } from "./california.js";
import { withStatus } from "./verifiedStatus.js";
import { statusEntries } from "./statusEntries.js";
import { createCryptosuite } from "@digitalbazaar/ecdsa-xi-2023-cryptosuite";
import { contexts } from "@digitalbazaar/credentials-context";
import { sha256, utf8 } from "../byteCodec.js";
import { isIssuerDid, isIssuerMethod, issuerKey } from "./issuerKey.js";
import { getRegistrySnapshot } from "../registry/sync.js";
import { assessIssuer } from "./authorization.js";
import { credentialBytes, licenseCoverage, licenseDirectory, licenseFrontFields, opticalCredential, requireLicense } from "./aamva.js";
import { printedSignature } from "./printedSignature.js";
import { decodeCompressed } from "./credentialBarcode.js";
import { checkProof } from "./checkProof.js";
import { record, timestamp } from "./profile.js";
import barcodeContext from "./barcodesContext.json";
import utopiaContext from "./utopiaContext.json";

const vc = "https://www.w3.org/ns/credentials/v2", barcode = "https://w3id.org/vc-barcodes/v1";
const utopia = "https://w3id.org/utopia/v2";
const names = [vc, barcode, utopia];
const documents = new Map([[vc, contexts.get(vc)], [barcode, barcodeContext], [utopia, utopiaContext]]);
const suites = ["ecdsa-rdfc-2019", "ecdsa-sd-2023", "eddsa-rdfc-2022", "ecdsa-xi-2023"];
const typeTable = new Map([
  ["context", new Map(names.map((url, i) => [url, 32768 + i]))],
  ["https://w3id.org/security#cryptosuiteString", new Map(suites.map((name, i) => [name, i + 1]))],
]);
const caTable = new Map([
  ["context", new Map([[vc, 1], [barcode, 2]])],
  ["https://w3id.org/security#cryptosuiteString", new Map([["ecdsa-xi-2023", 1]])],
  ["url", new Map([[caIssuer, 1], ...caBases.map((base, i) => [base, i + 2]), [caMethod, 5]])],
]);
const credentialType = "AamvaDriversLicenseScannableInformation";

async function documentLoader(url) {
  requireLicense(documents.has(url));
  return { contextUrl: null, documentUrl: url, document: documents.get(url) };
}

function checkContexts(arr, expected) {
  requireLicense(Array.isArray(arr) && [2, 3].includes(arr.length) && arr.every((v, i) => v === expected[i]));
}

export async function verifyLicenseCredential(text, snapshot = getRegistrySnapshot(), externalKeys) {
  const card = licenseDirectory(text);
  const printed = printedSignature(text, card);
  if (printed) return printed;
  const { optical, encoded, california, missingSignature } = opticalCredential(text, card);
  if (missingSignature) return { missingSignature };
  if (encoded === undefined) return { noCredential: true, barcodeFields: licenseFrontFields(optical) };
  const credential = await decodeCompressed(credentialBytes(encoded), california ? {
    prefix: [0xd9, 0xcb, 0x1d, 0x82, 0x1a, 0x01, 0xd9, 0x05, 0xc0], registryEntryId: 31000000,
    typeTableLoader: async () => caTable, documentLoader,
    compressedContexts: arr => checkContexts(arr, [1, 2]),
    validateContexts: arr => checkContexts(arr, [vc, barcode]),
  } : {
    prefix: [0xd9, 0xcb, 0x1d, 0x82, 0x18, 100], registryEntryId: 100,
    typeTableLoader: async () => typeTable, documentLoader,
    compressedContexts: arr => checkContexts(arr, [32768, 32769, 32770]),
    validateContexts: arr => checkContexts(arr, names),
  });
  record(credential, ["@context", "type", "issuer", "credentialSubject", "proof"],
    ["credentialStatus", "validFrom", "validUntil"]);
  const { type, issuer, proof, credentialSubject: subject } = credential;
  requireLicense(Array.isArray(type) && type.length === 2 && type[0] === "VerifiableCredential" && type[1] === "OpticalBarcodeCredential");
  record(subject, ["type", "protectedComponentIndex"]);
  requireLicense(subject.type === credentialType);
  const entries = california ? caEntries(credential.credentialStatus) : statusEntries(credential.credentialStatus, true);
  record(proof, ["type", "cryptosuite", "proofPurpose", "verificationMethod", "proofValue"], ["created"]);
  requireLicense(proof.type === "DataIntegrityProof" && proof.cryptosuite === "ecdsa-xi-2023" &&
    proof.proofPurpose === "assertionMethod" && typeof proof.proofValue === "string" && /^z[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(proof.proofValue));
  const keyId = proof.verificationMethod;
  if (typeof issuer === "string" && /^did:key:z[1-9A-HJ-NP-Za-km-z]{48}$/.test(issuer)) {
    requireLicense(keyId === issuer + "#" + issuer.slice(8));
  } else {
    requireLicense(isIssuerDid(issuer) && isIssuerMethod(keyId) && keyId.split("#")[0] === issuer);
  }
  if (california) requireLicense(issuer === caIssuer && keyId === caMethod);
  else requireLicense(issuer !== caIssuer);
  const publicKeyMultibase = california ? caKey : await issuerKey(issuer, keyId, snapshot, externalKeys);
  const from = credential.validFrom === undefined ? -Infinity : timestamp(credential.validFrom);
  const until = credential.validUntil === undefined ? Infinity : timestamp(credential.validUntil);
  const created = proof.created === undefined ? undefined : timestamp(proof.created);
  requireLicense(from < until);
  const info = { issuer, keyId, credentialType, from, until, created };
  if (!publicKeyMultibase) return { proofValid: null, ...info };
  const { fields, unsigned, canonical } = licenseCoverage(optical, subject.protectedComponentIndex);
  const extraInformation = await sha256(utf8.encode(canonical));
  if (!await checkProof(credential, publicKeyMultibase, {
    suite: createCryptosuite({ extraInformation }), loader: documentLoader,
  })) return { proofValid: false };
  const result = { ...info, proofValid: true, publicKeyMultibase, fields, unsigned };
  if (california) {
    for (const id of ["DAJ", "DBA", "DAQ"]) requireLicense(fields.some(field => field.id === id));
    result.caExpiry = caDate(optical.get("DBA"));
    result.source = { provider: "did:web", host: "credentials.dmv.ca.gov", id: keyId };
  }
  return withStatus({ ...result, ...assessIssuer(result, snapshot) }, entries);
}

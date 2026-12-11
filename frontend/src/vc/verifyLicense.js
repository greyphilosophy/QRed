import { createCryptosuite } from "@digitalbazaar/ecdsa-xi-2023-cryptosuite";
import { contexts } from "@digitalbazaar/credentials-context";
import { sha256, utf8 } from "../byteCodec.js";
import { isWebDid, isWebMethod } from "../registry/protocol.js";
import { getRegistrySnapshot } from "../registry/sync.js";
import { assessIssuer } from "./authorization.js";
import { credentialBytes, licenseCoverage, licenseSubfiles, requireLicense } from "./aamva.js";
import { decodeCompressed } from "./credentialBarcode.js";
import { checkProof } from "./checkProof.js";
import { timestamp } from "./birthProfile.js";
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
const credentialType = "AamvaDriversLicenseScannableInformation";

async function documentLoader(url) {
  requireLicense(documents.has(url));
  return { contextUrl: null, documentUrl: url, document: documents.get(url) };
}

function checkContexts(arr, expected) {
  requireLicense(Array.isArray(arr) && [2, 3].includes(arr.length) && arr.every((v, i) => v === expected[i]));
}

function knownProperties(obj, required, optional = []) {
  requireLicense(obj && Object.getPrototypeOf(obj) === Object.prototype &&
    required.every(key => Object.hasOwn(obj, key)) && Object.keys(obj).every(key => required.includes(key) || optional.includes(key)));
}

export async function verifyLicenseCredential(text, snapshot = getRegistrySnapshot()) {
  const { optical, encoded } = licenseSubfiles(text);
  if (encoded === undefined) return { noCredential: true };
  const credential = await decodeCompressed(credentialBytes(encoded), {
    prefix: [0xd9, 0xcb, 0x1d, 0x82, 0x18, 100], registryEntryId: 100,
    typeTableLoader: async () => typeTable, documentLoader,
    compressedContexts: arr => checkContexts(arr, [32768, 32769, 32770]),
    validateContexts: arr => checkContexts(arr, names),
  });
  knownProperties(credential, ["@context", "type", "issuer", "credentialSubject", "proof"],
    ["credentialStatus", "validFrom", "validUntil"]);
  const { type, issuer, proof, credentialSubject: subject } = credential;
  requireLicense(Array.isArray(type) && type.length === 2 && type[0] === "VerifiableCredential" && type[1] === "OpticalBarcodeCredential");
  knownProperties(subject, ["type", "protectedComponentIndex"]);
  requireLicense(subject.type === credentialType);
  if (credential.credentialStatus !== undefined) {
    const status = credential.credentialStatus;
    knownProperties(status, ["type", "terseStatusListBaseUrl", "terseStatusListIndex"]);
    requireLicense(status.type === "TerseBitstringStatusListEntry" && typeof status.terseStatusListBaseUrl === "string" &&
      status.terseStatusListBaseUrl.startsWith("https://") && Number.isSafeInteger(status.terseStatusListIndex) && status.terseStatusListIndex >= 0);
  }
  knownProperties(proof, ["type", "cryptosuite", "proofPurpose", "verificationMethod", "proofValue"], ["created"]);
  requireLicense(proof.type === "DataIntegrityProof" && proof.cryptosuite === "ecdsa-xi-2023" &&
    proof.proofPurpose === "assertionMethod" && typeof proof.proofValue === "string" && /^z[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(proof.proofValue));
  const keyId = proof.verificationMethod;
  let publicKeyMultibase;
  if (typeof issuer === "string" && /^did:key:z[1-9A-HJ-NP-Za-km-z]{48}$/.test(issuer)) {
    publicKeyMultibase = issuer.slice(8);
    requireLicense(keyId === issuer + "#" + publicKeyMultibase);
  } else {
    requireLicense(isWebDid(issuer) && isWebMethod(keyId) && keyId.split("#")[0] === issuer);
    publicKeyMultibase = snapshot?.issuers.find(record => record.id === issuer)?.keys.find(key => key.id === keyId)?.publicKeyMultibase;
  }
  const from = credential.validFrom === undefined ? -Infinity : timestamp(credential.validFrom);
  const until = credential.validUntil === undefined ? Infinity : timestamp(credential.validUntil);
  const created = proof.created === undefined ? undefined : timestamp(proof.created);
  requireLicense(from < until);
  const info = { issuer, keyId, credentialType, from, until, created };
  if (!publicKeyMultibase) return { proofValid: null, ...info };
  const { fields, unsigned, canonical } = licenseCoverage(optical, subject.protectedComponentIndex);
  const extraInformation = await sha256(utf8.encode(canonical));
  if (!await checkProof(credential, publicKeyMultibase, createCryptosuite({ extraInformation }), documentLoader)) return { proofValid: false };
  const result = { ...info, proofValid: true, publicKeyMultibase, fields, unsigned, status: "unavailable" };
  return { ...result, ...assessIssuer(result, snapshot) };
}

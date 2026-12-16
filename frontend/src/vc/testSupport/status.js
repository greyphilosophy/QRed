import { gzipSync } from "node:zlib";
import { signCredential } from "./barcode.js";

const vc = "https://www.w3.org/ns/credentials/v2";
export const issuer = "https://hospital.example/issuer";
export const url = purpose => "https://hospital.example/lists/" + purpose;
const proof = created => ({ type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019",
  proofPurpose: "assertionMethod", created });

export function statusEntry(purpose, index = "8") {
  return { type: "BitstringStatusListEntry", statusPurpose: purpose, statusListCredential: url(purpose), statusListIndex: index };
}

export function certificate(signer, credentialStatus, overrides = {}) {
  const created = "2026-01-01T00:00:00Z";
  return signCredential(signer, {
    "@context": [vc, "https://w3id.org/vital-records/v1rc1"],
    type: ["VerifiableCredential", "BirthCertificateCredential"], issuer, validFrom: created,
    credentialSubject: { type: "BirthCertificate", newborn: { type: "Newborn", name: "Avery Example",
      birthDate: "2023-10-05T00:00:00Z" } }, credentialStatus, ...overrides,
  }, proof(created));
}

export function signedList(signer, purpose, { time = Date.now() - 1000, bytes = new Uint8Array(16384),
  subject = {}, overrides = {} } = {}) {
  const created = new Date(time).toISOString(), id = url(purpose);
  return signCredential(signer, {
    "@context": [vc], type: ["VerifiableCredential", "BitstringStatusListCredential"],
    issuer, id, validFrom: created, validUntil: new Date(time + 3600000).toISOString(),
    credentialSubject: { id: id + "#list", type: "BitstringStatusList", statusPurpose: purpose,
      encodedList: "u" + gzipSync(bytes).toString("base64url"), ...subject }, ...overrides,
  }, proof(created));
}

import { disposableKey, signCredential } from "./barcode.js";

export const recordContexts = ["https://www.w3.org/ns/credentials/v2", "https://w3id.org/vital-records/v1rc4",
  "https://qred.org/contexts/birth-record-v1.jsonld"];

export function birthRecord() {
  return {
    type: "BirthCertificate", certificateNumber: "001234567", issuingState: "Oregon",
    registrationDate: "2023-10-06T08:30:00Z", deceased: false, amended: true,
    newborn: {
      type: "Newborn", givenName: "Riley", additionalName: "Lee", familyName: "Green", nameSuffix: "III",
      birthDate: "2023-10-05T14:29:00Z", sex: "Male",
      birthPlace: { type: "PostalAddress", addressLocality: "Olympia", county: "Thurston", addressRegion: "Washington" },
      parent: [
        { type: "Parent", parentNumber: "1", parentLabel: "Parent", givenName: "Robin", additionalName: "Jean",
          familyName: "Green", birthSurname: "Stone", maidenName: "Smith",
          birthPlace: { type: "PostalAddress", addressRegion: "Ohio" } },
        { type: "Father", parentNumber: "2", parentLabel: "Father", givenName: "Alex", additionalName: "James",
          familyName: "Gray", birthSurname: "Brown", maidenName: "White",
          birthPlace: { type: "PostalAddress", addressCountry: "Canada" } },
      ],
    },
  };
}

export function signRecord(credentialSubject = birthRecord(), { signer = disposableKey(), contexts = recordContexts, ...extra } = {}) {
  const created = "2026-01-01T00:00:00Z";
  return signCredential(signer, {
    "@context": [...contexts], type: ["VerifiableCredential", "BirthCertificateCredential"],
    issuer: "https://hospital.example/issuer", validFrom: created, credentialSubject, ...extra,
  }, { type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019", proofPurpose: "assertionMethod", created });
}

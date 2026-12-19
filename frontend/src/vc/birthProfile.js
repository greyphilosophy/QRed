import { genericAliases, templateLabels } from "../verifier/credentialLabels.js";
import { paperTerm } from "./paperTerms.js";
import { vitalContexts, VITAL_RC4 } from "./vitalRecords.js";
import { isIssuerDid, isIssuerMethod } from "./issuerKey.js";
import { check, record, plain, timestamp } from "./profile.js";

export function readProfile(credential) {
  record(credential, ["@context", "type", "issuer", "credentialSubject", "validFrom", "proof"], ["validUntil", "credentialStatus"]);
  const { type, issuer, credentialSubject: subject, proof } = credential;
  check(Array.isArray(type) && type.length === 2 && type[0] === "VerifiableCredential");
  if (!isIssuerDid(plain(issuer))) {
    const url = new URL(issuer);
    check(url.protocol === "https:" && !url.username && !url.password && !url.hash &&
      (url.href === issuer || url.origin === issuer));
  }
  record(proof, ["type", "created", "cryptosuite", "proofPurpose", "proofValue", "verificationMethod"]);
  check(proof.type === "DataIntegrityProof" && proof.cryptosuite === "ecdsa-rdfc-2019" &&
    proof.proofPurpose === "assertionMethod");
  const method = plain(proof.verificationMethod);
  check(/^did:key:z[1-9A-HJ-NP-Za-km-z]{48}$/.test(method) || isIssuerMethod(method));
  check(/^z[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(plain(proof.proofValue)));
  const from = timestamp(credential.validFrom), created = timestamp(proof.created);
  const until = credential.validUntil === undefined ? Infinity : timestamp(credential.validUntil);
  check(from < until);

  const context = credential["@context"][1];
  if (vitalContexts.has(context)) {
    check(type[1] === "BirthCertificateCredential");
    return { fields: birthFields(subject, context === VITAL_RC4), credentialType: type[1], from, created, until };
  }
  const credentialType = Object.hasOwn(context, plain(type[1])) ? context[type[1]] : type[1];
  check(paperTerm(credentialType));
  return { fields: textFields(subject, context, credentialType), credentialType, generic: true, from, created, until };
}

function textFields(subject, context, credentialType) {
  const fields = [];
  function visit(node, path) {
    check(node && Object.getPrototypeOf(node) === Object.prototype && Object.keys(node).length && path.length < 4);
    for (const [name, value] of Object.entries(node)) {
      check(Object.hasOwn(context, name) || name === "name" || name === "description");
      const parts = [...path, name];
      if (typeof value === "object") visit(value, parts);
      else {
        fields.push({ id: JSON.stringify(parts), label: parts.join(" · "), value: plain(value),
          aliases: genericAliases(name, templateLabels(credentialType, parts.join("."))) });
      }
    }
  }
  visit(subject, []);
  return fields;
}

function birthFields(subject, rc4) {
  record(subject, ["type", "newborn"], rc4
    ? ["certificationDate", "registrationDate", "certificateNumber"] : ["certificationDate"]);
  check(subject.type === "BirthCertificate");
  if (subject.certificationDate !== undefined) timestamp(subject.certificationDate);
  if (subject.registrationDate !== undefined) timestamp(subject.registrationDate);
  const child = subject.newborn;
  record(child, ["type", "name", "birthDate"], ["gender", "birthPlace", "parent", ...(rc4 ? ["sex"] : [])]);
  check(child.type === "Newborn");
  timestamp(child.birthDate);
  const fields = [];
  function add(id, label, value, requireLabel = false) {
    if (value !== undefined) fields.push({ id, label, value: plain(value), ...(requireLabel && { requireLabel }) });
  }
  add("name", "Name", child.name);
  add("birthDate", "Date of birth", child.birthDate.slice(0, 10));
  add("gender", "Gender", child.gender, rc4);
  if (rc4) {
    add("sex", "Sex", child.sex, true);
    add("certificateNumber", "Certificate number", subject.certificateNumber, true);
    add("registrationDate", "Registration date", subject.registrationDate?.slice(0, 10), true);
    add("certificationDate", "Certification date", subject.certificationDate?.slice(0, 10), true);
  }
  if (child.birthPlace !== undefined) {
    const labels = { streetAddress: "Street", addressLocality: "Locality", addressRegion: "Region",
      postalCode: "Postal code", addressCountry: "Country" };
    record(child.birthPlace, ["type"], Object.keys(labels));
    check(child.birthPlace.type === "PostalAddress");
    for (const [key, label] of Object.entries(labels)) add(key, "Birthplace · " + label, child.birthPlace[key]);
  }
  if (child.parent !== undefined) {
    check(Array.isArray(child.parent) && child.parent.length > 0 && child.parent.length <= 2);
    for (const [i, parent] of child.parent.entries()) {
      record(parent, ["type", "name"], ["namePriorToMarriage"]);
      check(parent.type === "Mother" || parent.type === "Father");
      add("parent" + i, parent.type, parent.name);
      add("priorName" + i, parent.type + "’s name before marriage", parent.namePriorToMarriage);
    }
  }
  return fields;
}

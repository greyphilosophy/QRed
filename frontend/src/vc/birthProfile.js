import { genericAliases, templateLabels } from "../verifier/credentialLabels.js";
import { paperTerm, VITAL } from "./paperTerms.js";
import { isIssuerDid, isIssuerMethod } from "./issuerKey.js";

function check(condition) {
  if (!condition) throw new Error("Unsupported credential profile");
}

function record(value, required, optional = []) {
  check(value && Object.getPrototypeOf(value) === Object.prototype);
  check(required.every(name => Object.hasOwn(value, name)));
  check(Object.keys(value).every(name => required.includes(name) || optional.includes(name)));
}

function plain(value) {
  check(typeof value === "string" && value.trim() && value.length <= 256 && !/[\p{Cc}\p{Bidi_Control}\uFFFD]/u.test(value));
  return value;
}

export function timestamp(value) {
  check(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(plain(value)));
  const ms = Date.parse(value);
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10));
  return ms;
}

export function readProfile(credential) {
  record(credential, ["@context", "type", "issuer", "credentialSubject", "validFrom", "proof"], ["validUntil"]);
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
  if (context === VITAL) {
    check(type[1] === "BirthCertificateCredential");
    return { fields: birthFields(subject), credentialType: type[1], from, created, until };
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
        check(fields.length < 32);
        fields.push({ id: JSON.stringify(parts), label: parts.join(" · "), value: plain(value),
          aliases: genericAliases(name, templateLabels(credentialType, parts.join("."))) });
      }
    }
  }
  visit(subject, []);
  return fields;
}

function birthFields(subject) {
  record(subject, ["type", "newborn"], ["certificationDate"]);
  check(subject.type === "BirthCertificate");
  if (subject.certificationDate !== undefined) timestamp(subject.certificationDate);
  const child = subject.newborn;
  record(child, ["type", "name", "birthDate"], ["gender", "birthPlace", "parent"]);
  check(child.type === "Newborn");
  timestamp(child.birthDate);
  const fields = [];
  function add(id, label, value) {
    if (value !== undefined) fields.push({ id, label, value: plain(value) });
  }
  add("name", "Name", child.name);
  add("birthDate", "Date of birth", child.birthDate.slice(0, 10));
  add("gender", "Gender", child.gender);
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

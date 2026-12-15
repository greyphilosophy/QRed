import templates from "./credentialTemplates.json";

export const printedLabels = {
  givenName: ["Given name", "First name", "Given names"],
  familyName: ["Family name", "Last name", "Surname"],
  birthDate: ["Date of birth", "Birth date", "Birthdate", "DOB"],
  issueDate: ["Date of issue", "Issue date", "Date issued"],
  expiryDate: ["Date of expiry", "Expiration date", "Expiry date", "Expires"],
  documentNumber: ["Document number", "License number", "Licence number", "DL No."],
  gender: ["Sex", "Gender"],
  addressLocality: ["City", "Town", "Locality"],
  addressRegion: ["State", "Region", "Province", "State or province"],
  streetAddress: ["Street", "Street address"],
  postalCode: ["Postal code", "ZIP", "ZIP code"],
};

function words(text) {
  return text.normalize("NFC").trim().replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").replace(/[-_\s]+/g, " ");
}

export function labelKey(text) {
  return words(text).toLowerCase().replaceAll("’", "'")
    .replace(/[:.,]+$/, "").trimEnd().replace(/^d\.? ?o\.? ?b$/, "dob");
}

export function labelAliases(...names) {
  return [...new Set(names.map(labelKey))];
}

const vocabulary = new Map();
for (const [name, labels] of Object.entries(printedLabels)) {
  if (name === "documentNumber") continue;
  vocabulary.set(labelKey(name), labels);
  if (name === "familyName" || name === "givenName" || name === "birthDate") {
    for (const term of labels) vocabulary.set(labelKey(term), labels);
  }
}

export function templateLabels(type, path, namespace) {
  if (!Object.hasOwn(templates, type)) return [];
  const template = templates[type];
  if (!template.fields || template.namespace !== namespace || !Object.hasOwn(template.fields, path)) return [];
  return template.fields[path];
}

export function genericAliases(identifier, extra = []) {
  return labelAliases(identifier, identifier.toLowerCase(), ...(vocabulary.get(labelKey(identifier)) || []), ...extra);
}

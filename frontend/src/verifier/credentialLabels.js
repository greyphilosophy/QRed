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

export function labelKey(text) {
  return text.normalize("NFC").trim().toLowerCase().replaceAll("’", "'")
    .replace(/[:.,]+$/, "").replace(/[_\s]+/g, " ").replace(/^d\.? ?o\.? ?b$/, "dob");
}

export function labelAliases(...names) {
  return [...new Set(names.map(labelKey))];
}

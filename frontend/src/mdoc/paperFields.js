import { genericAliases, labelAliases, printedLabels, templateLabels } from "../verifier/credentialLabels.js";

export const licenseNamespace = "org.iso.18013.5.1";
export const licenseType = licenseNamespace + ".mDL";

const paperLabels = [
  ["given_name", printedLabels.givenName],
  ["family_name", printedLabels.familyName],
  ["birth_date", printedLabels.birthDate],
  ["issue_date", printedLabels.issueDate],
  ["expiry_date", printedLabels.expiryDate],
  ["document_number", printedLabels.documentNumber],
  ["issuing_authority", ["Issuing authority", "Issued by"]],
  ["issuing_jurisdiction", ["Issuing jurisdiction", "Jurisdiction"]],
  ["issuing_country", ["Issuing country", "Country of issue"]],
  ["un_distinguishing_sign", ["UN distinguishing sign", "Country sign"]],
  ["administrative_number", ["Administrative number", "Audit number"]],
  ["resident_address", ["Residential address", "Address", "Residence", ...printedLabels.streetAddress]],
  ["resident_city", printedLabels.addressLocality],
  ["resident_state", printedLabels.addressRegion],
  ["resident_postal_code", printedLabels.postalCode],
  ["resident_country", ["Country of residence", "Resident country"]],
  ["sex", ["Sex (numeric code)", ...printedLabels.gender]],
  ["height", ["Height (cm)", "Height", "Hgt"]],
  ["weight", ["Weight (kg)", "Weight", "Wgt"]],
  ["eye_colour", ["Eye color", "Eye colour", "Eyes"]],
  ["hair_colour", ["Hair color", "Hair colour", "Hair"]],
  ["birth_place", ["Place of birth", "Birth place"]],
  ["nationality", ["Nationality"]],
  ["given_name_national_character", ["Given name in national characters"]],
  ["family_name_national_character", ["Family name in national characters"]],
  ["driving_privileges", ["Driving privileges"]],
  ["portrait", ["Portrait"]],
  ["signature_usual_mark", ["Signature or usual mark"]],
];
export const paperClaims = paperLabels.map(([id, labels]) => [id, labels[0]]);

const drivingLicenceLabels = new Map([
  ...paperLabels,
  ["age_over_18", ["Age 18 or older", "Age over 18"]],
]);

export function mdocPaperFields(disclosed, docType) {
  const license = docType === undefined || docType === licenseType;
  const fields = disclosed.filter(field => field.comparable !== false);
  const identifiers = new Set(), repeated = new Set();
  for (const { identifier } of fields) {
    if (identifiers.has(identifier)) repeated.add(identifier);
    identifiers.add(identifier);
  }
  return fields.map(({ namespace, identifier, value, typedValue }) => {
    const id = JSON.stringify([namespace, identifier]);
    const names = license && namespace === licenseNamespace && drivingLicenceLabels.get(identifier);
    const extra = templateLabels(docType, identifier, namespace);
    const aliases = names ? labelAliases(...names, identifier, ...extra) : genericAliases(identifier, extra);
    const label = names?.[0] || identifier.replaceAll("_", " ");
    return { id, label: repeated.has(identifier) ? label + " (" + namespace + ")" : label, aliases,
      value: typeof typedValue === "boolean" ? (typedValue ? "Yes" : "No") : value };
  });
}

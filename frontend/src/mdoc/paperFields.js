import { labelAliases, printedLabels } from "../verifier/credentialLabels.js";

const paperLabels = [
  ["given_name", printedLabels.givenName],
  ["family_name", printedLabels.familyName],
  ["birth_date", printedLabels.birthDate],
  ["issue_date", printedLabels.issueDate],
  ["expiry_date", printedLabels.expiryDate],
  ["document_number", printedLabels.documentNumber],
];
export const paperClaims = paperLabels.map(([id, labels]) => [id, labels[0]]);

const drivingLicenceLabels = new Map([
  ...paperLabels,
  ["age_over_18", ["Age 18 or older", "Age over 18"]],
]);

export function mdocPaperFields(disclosed) {
  const fields = disclosed.filter(field => field.comparable !== false);
  const identifiers = new Set(), repeated = new Set();
  for (const { identifier } of fields) {
    if (identifiers.has(identifier)) repeated.add(identifier);
    identifiers.add(identifier);
  }
  return fields.map(({ namespace, identifier, value, typedValue }) => {
    const id = JSON.stringify([namespace, identifier]);
    const names = namespace === "org.iso.18013.5.1" && drivingLicenceLabels.get(identifier);
    const aliases = labelAliases(...(names || []), identifier);
    const label = names?.[0] || identifier.replaceAll("_", " ");
    return { id, label: repeated.has(identifier) ? label + " (" + namespace + ")" : label, aliases,
      value: typeof typedValue === "boolean" ? (typedValue ? "Yes" : "No") : value };
  });
}

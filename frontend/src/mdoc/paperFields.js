import { compareField, valueRows } from "../vc/birthPageMatch.js";

const drivingLicenceLabels = new Map([
  ["given_name", ["Given name", "First name", "Given names"]],
  ["family_name", ["Family name", "Last name", "Surname"]],
  ["birth_date", ["Date of birth", "Birth date", "DOB", "D.O.B."]],
  ["issue_date", ["Date of issue", "Issue date", "Date issued"]],
  ["expiry_date", ["Date of expiry", "Expiration date", "Expiry date"]],
  ["document_number", ["Document number", "License number", "Licence number"]],
  ["age_over_18", ["Age 18 or older", "Age over 18"]],
]);

function labelKey(text) {
  return text.normalize("NFC").trim().toLowerCase().replace(/[:.,]+$/, "").replace(/[_\s]+/g, " ");
}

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
    const aliases = [...new Set([...(names || []), identifier.replaceAll("_", " ")].map(labelKey))];
    const label = names?.[0] || identifier.replaceAll("_", " ");
    return { id, label: repeated.has(identifier) ? label + " (" + namespace + ")" : label, aliases,
      value: typeof typedValue === "boolean" ? (typedValue ? "Yes" : "No") : value };
  });
}

function findUnlabelledValue(field, rows) {
  const expected = field.value.trim().split(/\s+/);
  if (expected.length > 24) return [];
  for (const row of rows) {
    if (row.role) continue;
    for (let i = 0; i + expected.length <= row.words.length; i++) {
      if (expected.every((part, j) => part === row.words[i + j].text)) {
        return [{ words: row.words.slice(i, i + expected.length), observed: field.value, uncertain: true }];
      }
    }
  }
  return [];
}

export function matchMdocFields(fields, page) {
  const labels = new Map();
  for (const field of fields) {
    for (const alias of field.aliases) {
      if (!labels.has(alias)) labels.set(alias, []);
      labels.get(alias).push(field.id);
    }
  }
  const rows = valueRows(page, words => {
    const label = labelKey(words.map(word => word.text).join(" "));
    return labels.has(label) ? label : undefined;
  });
  return fields.map(field => {
    const candidates = rows.filter(row => field.aliases.includes(row.role) && row.words.length)
      .map(({ role, words }) => ({ words, observed: words.map(word => word.text).join(" ").normalize("NFC"),
        uncertain: labels.get(role).length !== 1 }));
    return compareField(field, candidates.length ? candidates : findUnlabelledValue(field, rows));
  });
}

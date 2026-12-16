import { caDate } from "./california.js";
import { decodeBase64Url, encodeBase64Url } from "../byteCodec.js";
import { isLicenseBarcode } from "../qr/qrPayload.js";
import { labelAliases, printedLabels, templateLabels } from "../verifier/credentialLabels.js";

const mandatory = {
  DAC: "Given name", DAD: "Middle name", DAG: "Street address", DAI: "City", DAJ: "State or province",
  DAK: "Postal code", DAQ: "License number", DAU: "Height", DAY: "Eye color", DBA: "Expiration date",
  DBB: "Date of birth", DBC: "Sex", DBD: "Issue date", DCA: "Vehicle class", DCB: "Restrictions",
  DCD: "Endorsements", DCF: "Document discriminator", DCG: "Country", DCS: "Family name",
  DDE: "Family name truncation", DDF: "Given name truncation", DDG: "Middle name truncation",
};
const optional = {
  DAH: "Address line 2", DAZ: "Hair color", DCU: "Name suffix",
  DAW: "Weight (lb)", DCK: "Inventory control number", DDA: "Compliance type",
};
const aliases = {
  DAC: printedLabels.givenName, DCS: printedLabels.familyName, DAQ: printedLabels.documentNumber,
  DBB: printedLabels.birthDate, DBA: printedLabels.expiryDate, DBD: printedLabels.issueDate,
  DBC: printedLabels.gender, DAG: printedLabels.streetAddress, DAI: printedLabels.addressLocality,
  DAJ: printedLabels.addressRegion, DAK: printedLabels.postalCode,
};

export function requireLicense(condition) {
  if (!condition) throw Error("Unsupported license barcode");
}

export function readFields(contents, latin1 = false) {
  const printable = latin1 ? /^[\x20-\x7e\xa0-\xff]*$/ : /^[\x20-\x7e]*$/;
  const fields = new Map();
  for (const row of contents.split("\n")) {
    const id = row.slice(0, 3), value = row.slice(3);
    requireLicense(/^[A-Z]{3}$/.test(id) && printable.test(value) && !fields.has(id));
    fields.set(id, value);
  }
  return fields;
}

export function licenseDirectory(text) {
  requireLicense(isLicenseBarcode(text) && /^\d{12}$/.test(text.slice(9, 21)));
  const count = Number(text.slice(19, 21));
  requireLicense(count > 0 && count <= 32);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const at = 21 + i * 10;
    const entry = /^([A-Z]{2})(\d{4})(\d{4})$/.exec(text.slice(at, at + 10));
    requireLicense(entry);
    entries.push({ type: entry[1], start: Number(entry[2]), length: Number(entry[3]) });
  }
  entries.sort((a, b) => a.start - b.start);
  const files = new Map();
  let offset = 21 + count * 10;
  const shifted = count === 2 && entries[0].start === offset - 10;
  for (const entry of entries) {
    const { type, length } = entry;
    const start = entry.start + (shifted ? 10 : 0);
    requireLicense(start === offset && length >= 3 && !files.has(type) && text.slice(start, start + 2) === type);
    let end = start + length;
    // The published registry-100 example retained the older ZZ length after its Base64 encoding grew by four.
    if (type === "ZZ" && start === entries.at(-1).start && length === 202 && end + 4 === text.length &&
        text.startsWith("ZZZZA2csdghhk", start) && /^[A-Za-z0-9+/_=-]+\r$/.test(text.slice(start + 5))) end += 4;
    requireLicense(end <= text.length && text[end - 1] === "\r");
    files.set(type, text.slice(start + 2, end - 1));
    offset = end;
  }
  requireLicense(offset === text.length && files.has("DL") !== files.has("ID"));
  const contents = files.get("DL") ?? files.get("ID");
  const optical = readFields(contents.startsWith("\n") ? contents.slice(1) : contents, true);
  return { files, optical, shifted };
}

export function opticalCredential(text, { files, optical, shifted }) {
  requireLicense(!shifted && [...optical.values()].every(value => /^[\x20-\x7e]*$/.test(value)));
  const california = text.slice(9, 15) === "636014";
  const zc = files.get("ZC");
  if (california || optical.get("DAJ") === "CA" || zc?.split("\n").some(row => row.startsWith("ZCE"))) {
    requireLicense(california && optical.get("DAJ") === "CA" && !files.has("ZZ"));
    const issued = caDate(optical.get("DBD"));
    const encoded = zc === undefined ? undefined : readFields(zc).get("ZCE");
    if (encoded === undefined && issued >= "2025-09-29") return { missingSignature: true };
    return { optical, encoded, california };
  }
  const encoded = files.has("ZZ") ? readFields(files.get("ZZ")).get("ZZA") : undefined;
  requireLicense(!files.has("ZZ") || encoded !== undefined);
  return { optical, encoded };
}

export function credentialBytes(text) {
  requireLicense(typeof text === "string" && text.length <= 3000 &&
    /^(?:[A-Za-z0-9_-]+|[A-Za-z0-9+/]+)={0,2}$/.test(text));
  const bytes = decodeBase64Url(text);
  const canonical = encodeBase64Url(bytes);
  const normalized = text.replaceAll("+", "-").replaceAll("/", "_");
  requireLicense(normalized === canonical || normalized === canonical.padEnd(Math.ceil(canonical.length / 4) * 4, "="));
  return bytes;
}

export function licenseField(id, value) {
  const extraLabels = templateLabels("AamvaDriversLicenseScannableInformation", id);
  const label = mandatory[id] || optional[id] || id;
  return { id, label, value, aliases: labelAliases(id, label, ...(aliases[id] || []), ...extraLabels) };
}

const frontFields = [
  "DCS", "DAC", "DAD", "DBB", "DAQ", "DBA", "DBD", "DAG", "DAI", "DAJ", "DAK",
  "DBC", "DAU", "DAY", "DAW", "DCA", "DCB", "DCD", "DCF", "DAH", "DAZ", "DCU",
];

export function licenseFrontFields(optical) {
  const fields = [];
  for (const id of frontFields) {
    const value = optical.get(id)?.trim();
    if (value) fields.push(licenseField(id, value));
  }
  return fields;
}

export function licenseCoverage(optical, index) {
  requireLicense(typeof index === "string" && /^u[A-Za-z0-9_-]{4}$/.test(index));
  const bits = decodeBase64Url(index.slice(1));
  requireLicense((bits[2] & 3) === 0);
  const ids = Object.keys(mandatory).sort().filter((id, i) => bits[i >>> 3] & (128 >> (i % 8)));
  requireLicense(ids.every(id => optical.has(id) && optical.get(id).trim().length));
  const fields = [], unsigned = [];
  for (const [id, value] of optical) {
    (ids.includes(id) ? fields : unsigned).push(licenseField(id, value));
  }
  return { fields, unsigned, canonical: ids.map(id => id + optical.get(id) + "\n").join("") };
}

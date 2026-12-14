import { Tagged } from "cborg";
import { readTime, record, requireMdoc as check, text } from "./cbor.js";
import { licenseNamespace, licenseType } from "./paperFields.js";

function fullDate(date) {
  check(date instanceof Tagged && date.tag === 1004 && typeof date.value === "string" &&
    /^\d{4}-\d\d-\d\d$/.test(date.value));
  const time = Date.parse(date.value);
  check(Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date.value);
  return date.value;
}

function privilegeCode(entry) {
  record(entry, ["code"], ["sign", "value"]);
  return ["code", "sign", "value"].filter(key => entry.has(key))
    .map(key => key + " " + text(entry.get(key))).join(" ");
}

function drivingPrivileges(categories) {
  check(Array.isArray(categories));
  if (!categories.length) return "No categories listed";
  return categories.map(category => {
    record(category, ["vehicle_category_code"], ["issue_date", "expiry_date", "codes"]);
    const parts = ["Category " + text(category.get("vehicle_category_code"))];
    if (category.has("issue_date")) parts.push("issued " + fullDate(category.get("issue_date")));
    if (category.has("expiry_date")) parts.push("expires " + fullDate(category.get("expiry_date")));
    if (category.has("codes")) {
      const codes = category.get("codes");
      check(Array.isArray(codes) && codes.length > 0);
      parts.push(...codes.map(privilegeCode));
    }
    return parts.join(" · ");
  }).join("\n");
}

export function nearbyField(namespace, identifier, data, { requested, signer, validFrom }) {
  check(namespace === licenseNamespace && requested.has(identifier), "disclosure");
  const field = { namespace, identifier };
  switch (identifier) {
    case "portrait":
    case "signature_usual_mark":
      check(data instanceof Uint8Array && data.length > 0);
      return { ...field, comparable: false, image: data, value: `Image (${data.length} bytes)` };
    case "driving_privileges":
      return { ...field, comparable: false, value: drivingPrivileges(data) };
    case "sex":
    case "height":
    case "weight":
      check(Number.isSafeInteger(data) && data >= 0);
      return { ...field, value: String(data) };
    case "birth_date":
      return { ...field, value: fullDate(data) };
    case "issue_date":
    case "expiry_date":
      if (data?.tag === 0) readTime(data);
      else fullDate(data);
      if (identifier === "issue_date") check(Date.parse(data.value) <= validFrom, "validity");
      return { ...field, value: data.value };
    case "issuing_country":
      check(data === signer.country);
      break;
    case "issuing_jurisdiction":
      check(signer.province === undefined || data === signer.province);
      break;
    case "un_distinguishing_sign":
      if (data === "") return { ...field, value: "(empty text)", comparable: false };
      break;
  }
  check(text(data, 4096).trim());
  return { ...field, value: data };
}

export function missingFields(docType, fields, requested, errors) {
  check(docType === licenseType && fields.length > 0, "disclosure");
  const missing = new Set(requested);
  for (const field of fields) check(missing.delete(field.identifier), "disclosure");
  if (errors !== undefined) {
    check(errors instanceof Map && errors.size === 1, "disclosure");
    const items = errors.get(licenseNamespace);
    check(items instanceof Map && items.size > 0, "disclosure");
    for (const [id, code] of items) {
      check(missing.has(id) && Number.isSafeInteger(code), "disclosure");
    }
  }
  return [...missing];
}

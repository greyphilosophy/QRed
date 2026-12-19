import { check, plain, record, timestamp } from "./profile.js";

const childNames = { givenName: "First name", additionalName: "Middle name", familyName: "Last name" };
const structured = Object.keys(childNames);
const address = {
  streetAddress: "Street", addressLocality: "Locality", addressRegion: "Region",
  postalCode: "Postal code", addressCountry: "Country",
};
const placeParts = { addressLocality: "City", addressRegion: "State", addressCountry: "Country" };
const parentNames = { ...childNames, familyName: "Current last name", birthSurname: "Last name at birth",
  maidenName: "Maiden name" };
const capitalize = key => key[0].toUpperCase() + key.slice(1);

function placeFields(place, labels, extended, visit) {
  if (place === undefined) return;
  const allowed = extended ? { ...labels, county: "County" } : labels;
  record(place, ["type"], Object.keys(allowed));
  check(place.type === "PostalAddress");
  for (const [key, label] of Object.entries(allowed)) visit(key, label, place[key]);
}

function parents(list, rc4, extended, fields, add) {
  if (list === undefined) return;
  check(Array.isArray(list) && list.length > 0 && list.length <= 2);
  const slots = new Set();
  const entries = [];
  for (const [i, parent] of list.entries()) {
    record(parent, ["type", ...(extended ? ["parentNumber"] : [])], [
      "name", "namePriorToMarriage", ...(rc4 ? [...structured, "birthPlace"] : []),
      ...(extended ? ["parentLabel", "birthSurname", "maidenName"] : []),
    ]);
    check(parent.type === "Mother" || parent.type === "Father" || (extended && parent.type === "Parent"));
    if (!rc4) check(parent.name !== undefined);
    const slot = parent.parentNumber;
    if (extended) {
      check((slot === "1" || slot === "2") && !slots.has(slot));
      slots.add(slot);
    }
    entries.push({ parent, slot, i });
  }
  if (extended) entries.sort((a, b) => Number(a.slot) - Number(b.slot));
  for (const { parent, slot, i } of entries) {
    const label = extended ? "Parent " + slot : parent.type;
    const prefix = extended ? "p" + slot : "parent" + i;
    const role = extended ? prefix : parent.type.toLowerCase();
    const component = (key, title, value) =>
      add(prefix + capitalize(key), label + " · " + title, value, true, role + capitalize(key));
    const count = fields.length;
    if (extended) {
      component("label", "Label", parent.parentLabel);
      component("name", "Name", parent.name);
      component("priorName", "Name before marriage", parent.namePriorToMarriage);
    } else {
      add(prefix, label, parent.name);
      add("priorName" + i, label + "’s name before marriage", parent.namePriorToMarriage,
        !parent.name, !parent.name && role + "Prior");
    }
    for (const [key, title] of Object.entries(parentNames)) component(key, title, parent[key]);
    placeFields(parent.birthPlace, placeParts, extended, (key, title, value) =>
      component(key, "Birthplace · " + title, value));
    check(fields.length > count);
  }
}

// Attachment D numbers the child's city/county/state together and each parent's birthplace once.
function coveredItems(fields) {
  const ids = new Set(fields.map(field => field.id));
  const single = ["certificateNumber", "issuingState", "birthDate", "sex", ...structured, "nameSuffix", "registrationDate"];
  let total = single.filter(id => ids.has(id)).length;
  if (["addressLocality", "county", "addressRegion"].every(id => ids.has(id))) total++;
  for (const prefix of ["p1", "p2"]) {
    total += ["label", ...Object.keys(parentNames)].filter(key => ids.has(prefix + capitalize(key))).length;
    if ([...Object.keys(placeParts), "county"].some(key => ids.has(prefix + capitalize(key)))) total++;
  }
  return total;
}

export function birthFields(subject, rc4, extended) {
  record(subject, ["type", "newborn"], ["certificationDate", ...(rc4 ? ["registrationDate", "certificateNumber"] : []),
    ...(extended ? ["issuingState", "deceased", "amended"] : [])]);
  check(subject.type === "BirthCertificate");
  if (subject.certificationDate !== undefined) timestamp(subject.certificationDate);
  if (subject.registrationDate !== undefined) timestamp(subject.registrationDate);
  const child = subject.newborn;
  record(child, ["type", "birthDate"], ["name", "gender", "birthPlace", "parent",
    ...(rc4 ? ["sex", ...structured] : []), ...(extended ? ["nameSuffix"] : [])]);
  check(child.type === "Newborn");
  check(child.name !== undefined || child.givenName !== undefined || child.familyName !== undefined);
  timestamp(child.birthDate);
  const fields = [];
  function add(id, label, value, requireLabel = false, role) {
    if (value !== undefined) fields.push({ id, label, value: plain(value), ...(requireLabel && { requireLabel }),
      ...(role && { role }) });
  }
  add("name", "Name", child.name);
  for (const [key, label] of Object.entries(childNames)) add(key, "Child · " + label, child[key], true);
  add("nameSuffix", "Child · Suffix", child.nameSuffix, true);
  add("birthDate", "Date of birth", child.birthDate.slice(0, 10));
  add("gender", "Gender", child.gender, rc4);
  if (rc4) {
    add("sex", "Sex", child.sex, true);
    add("certificateNumber", "Certificate number", subject.certificateNumber, true);
    add("issuingState", "Issuing state", subject.issuingState, true);
    add("registrationDate", "Registration date", subject.registrationDate?.slice(0, 10), true);
    add("certificationDate", "Certification date", subject.certificationDate?.slice(0, 10), true);
  }
  placeFields(child.birthPlace, address, extended, (key, label, value) =>
    add(key, "Birthplace · " + label, value, extended));
  parents(child.parent, rc4, extended, fields, add);
  if (!extended) return { fields };

  const birthRecord = { covered: coveredItems(fields) };
  for (const [key, label] of [["deceased", "Deceased"], ["amended", "Amended"]]) {
    const value = subject[key];
    check(value === undefined || typeof value === "boolean");
    birthRecord[key] = value ?? null;
    if (value !== undefined) add(key, label, value ? "Yes" : "No", true);
  }
  return { fields, birthRecord };
}

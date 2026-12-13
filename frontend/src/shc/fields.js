import { check } from "./error.js";

function text(value) {
  check(typeof value === "string" && value.trim().length && value.length <= 256 &&
    !/[\p{Cc}\p{Bidi_Control}\p{Cs}\uFEFF\uFFFD]/u.test(value));
  return value;
}

export function healthFields(vc) {
  check(Array.isArray(vc?.type) && vc.type.includes("https://smarthealth.cards#health-card")
    && vc.type.every(value => typeof value === "string"));
  const { fhirVersion, fhirBundle } = vc.credentialSubject;
  check(fhirVersion === "4.0.1" && fhirBundle?.resourceType === "Bundle" && fhirBundle.type === "collection");
  const { entry } = fhirBundle;
  check(Array.isArray(entry) && entry.length && entry.length <= 64);
  const urls = new Set(entry.map(e => text(e.fullUrl)));
  check(urls.size === entry.length);
  const patients = entry.filter(e => e.resource?.resourceType === "Patient");
  check(patients.length <= 1);
  const [patient] = patients;
  const fields = [];
  const add = (label, value) => {
    if (value !== undefined) fields.push({ label, value: text(value) });
  };
  const coding = (label, concept) => {
    const first = concept?.coding?.[0];
    add(label, first?.code);
    add(label + " system", first?.system);
  };
  for (const [index, { resource }] of entry.entries()) {
    const type = text(resource.resourceType);
    check(/^[A-Z][A-Za-z0-9]{0,63}$/.test(type));
    const prefix = "Entry " + (index + 1) + " · ";
    add(prefix + "Resource", type);
    if (type === "Patient") {
      const name = resource.name?.[0];
      if (name?.given !== undefined) {
        check(Array.isArray(name.given) && name.given.length <= 16);
        add("Given names", name.given.map(text).join(" "));
      }
      add("Family name", name?.family);
      add("Birth date", resource.birthDate);
    } else if (type === "Immunization" || type === "Observation") {
      const reference = type === "Immunization" ? resource.patient : resource.subject;
      if (patient) check(reference?.reference === patient.fullUrl);
      add(prefix + "Status", resource.status);
      if (type === "Immunization") {
        coding(prefix + "Vaccine code", resource.vaccineCode);
        add(prefix + "Date", resource.occurrenceDateTime);
      } else {
        coding(prefix + "Observation code", resource.code);
        add(prefix + "Date", resource.effectiveDateTime);
        coding(prefix + "Result code", resource.valueCodeableConcept);
      }
    }
  }
  return fields;
}

import rc4 from "./vitalRecordsRc4.json" with { type: "json" };

const xml = "http://www.w3.org/2001/XMLSchema#";
const schema = "https://schema.org/";
const vital = "https://w3id.org/vital-records#";

function terms(namespace, names, type) {
  return Object.fromEntries(names.split(/\s+/).map(name => {
    const uri = namespace + name;
    return [name, type ? { "@id": uri, "@type": xml + type } : uri];
  }));
}

const rc1 = {
  "@context": {
    "@protected": true, id: "@id", type: "@type",
    ...terms(schema, "name"),
    ...terms(vital, `Attendant BirthCertificate BirthCertificateCredential Certifier Facility Father Mother
      Newborn PregnancyOutcome apgarScore attendant birthLength birthPlace birthWeight certifier facility
      gestationEstimation height mailingAddress newborn parent prePregnancyWeight pregnancyOutcome
      residenceAddress transferEvent transferredToFacility weightAtDelivery`),
    ...terms(vital, `abnormalCondition birthLocationDescription birthOrder birthPlurality cigaretteUsage
      congenitalAnomaly county educationLevel facilityIdentifier gender hispanicBackground infectionPresentOrTreated
      laborAndDeliveryCharacteristic laborOnset maternalMorbidity maternalRiskFactor medicalRecordNumber
      methodOfDelivery namePriorToMarriage obstetricProcedure otherOutcome paymentSource race socialSecurityNumber
      status title`, "string"),
    ...terms(vital, `birthDate certificationDate eventDate firstPrenatalVisitDate lastPrenatalVisitDate
      registrationDate`, "dateTimeStamp"),
    ...terms(vital, "breastfed foodAssistanceDuringPregnancy liveBirth married paternityAcknowledgement ssnRequested", "boolean"),
    ...terms(vital, "lastMensesDate", "date"),
    ...terms(vital, "totalPrenatalVisits", "positiveInteger"),
    Observation: {
      "@id": schema + "Observation",
      "@context": {
        ...terms(schema, "description unitCode variableMeasured"),
        ...terms(schema, "observationDate", "dateTime"),
        ...terms(schema, "value", "unsignedInt"),
      },
    },
    PostalAddress: {
      "@id": schema + "PostalAddress",
      "@context": terms(schema, "addressCountry addressLocality addressRegion postalCode streetAddress"),
    },
  },
};

export const BIRTH_RECORD = "https://qred.org/contexts/birth-record-v1.jsonld";
export const VITAL_RC4 = "https://w3id.org/vital-records/v1rc4";
export const vitalContexts = new Map([
  ["https://w3id.org/vital-records/v1rc1", rc1],
  [VITAL_RC4, rc4],
]);

export function isBirthRecordContext(list) {
  return list.length === 3 && list[1] === VITAL_RC4 && list[2] === BIRTH_RECORD;
}

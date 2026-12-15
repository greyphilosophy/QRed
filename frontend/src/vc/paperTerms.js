import { contexts } from "@digitalbazaar/credentials-context";

export const VC = "https://www.w3.org/ns/credentials/v2";
export const VITAL = "https://w3id.org/vital-records/v1rc1";

const base = contexts.get(VC)["@context"];
const reserved = new Set([
  ...Object.keys(base), ...Object.keys(base.VerifiableCredential["@context"]),
  ...Object.keys(base.DataIntegrityProof["@context"]), ...Object.getOwnPropertyNames(Object.prototype),
  "BirthCertificateCredential", "OpticalBarcodeCredential", "AamvaDriversLicenseScannableInformation",
]);

export function paperTerm(iri) {
  if (typeof iri !== "string" || iri.length > 256 || !/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9./_#-]+$/.test(iri)) return;
  const term = iri.split(/[/#]/).at(-1);
  if (/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(term) && !reserved.has(term) && new URL(iri).href === iri) return term;
}

export function paperTerms(context) {
  if (!context || (Object.getPrototypeOf(context) !== Object.prototype && !(context instanceof Map))) return false;
  const entries = context instanceof Map ? [...context] : Object.entries(context);
  return entries.length > 0 && entries.length <= 16 &&
    entries.every(([name, iri]) => typeof name === "string" && paperTerm(iri) === name);
}

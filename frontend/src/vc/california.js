import { check, record } from "./profile.js";

// California DMV, Verifying Digital Signatures on California DL/ID Documents, pp. 3–5.
// https://credentials.dmv.ca.gov/.well-known/did.json, assertionMethod, 2026-12-15.
export const caIssuer = "did:web:credentials.dmv.ca.gov";
export const caMethod = caIssuer + "#vm-vcb-1";
export const caKey = "zDnaeskmyLDwiAmeewyrsaG5SaM3Nz3oSRsw1D17i7USTks9J";
export const caLength = 2 ** 26;
export const caBases = [1, 2, 3].map(n => "https://api.credentials.dmv.ca.gov/status/dlid/" + n + "/status-lists");

export function caListId(base, partition) {
  check(caBases.includes(base) && Number.isInteger(partition) && partition >= 0 && partition < 64);
  return base + "/revocation/" + partition;
}

export function caEntries(value) {
  record(value, ["type", "terseStatusListBaseUrl", "terseStatusListIndex"]);
  const { terseStatusListIndex: index, terseStatusListBaseUrl: base } = value;
  check(value.type === "TerseBitstringStatusListEntry" && Number.isSafeInteger(index));
  return [{ purpose: "revocation", id: caListId(base, Math.floor(index / caLength)),
    index: index % caLength, terse: true, partitionBits: caLength }];
}

export function caDate(value) {
  check(typeof value === "string" && /^\d{8}$/.test(value));
  const date = value.slice(4) + "-" + value.slice(0, 2) + "-" + value.slice(2, 4);
  check(new Date(date).toISOString().slice(0, 10) === date);
  return date;
}

export function caExpired(date, now) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(now);
  return today > date;
}

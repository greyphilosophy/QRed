import { afterEach, expect, it, vi } from "vitest";
import { digest } from "../verifier/testSupport/sealingOcrTrace.js";
import { barcode, disposableKey } from "./testSupport/barcode.js";
import { birthRecord, signRecord, recordContexts } from "./testSupport/birthRecord.js";
import { readProfile } from "./birthProfile.js";
import { decodeBarcode, documentLoader, requireContexts } from "./credentialBarcode.js";
import { verifyBirthCredential } from "./verify.js";

afterEach(() => vi.unstubAllGlobals());
const verify = async signed => verifyBirthCredential(await barcode(signed), null);
const values = result => Object.fromEntries(result.fields.map(field => [field.id, field.value]));

it("pins the separately versioned birth-record terms used for CBOR-LD numbering", async () => {
  const { document } = await documentLoader(recordContexts[2]);
  const sorted = JSON.stringify(document, (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  expect(digest(sorted)).toBe("5153febaf5a7d69e0eb1a47d7c0ab8ccdcbeef0aebd2878f084149c9dc2bd0e7");
});

it("verifies all 24 items and both flags offline, with a composite birthplace and distinct parent surnames", async () => {
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected fetch"); }));
  const signed = await signRecord();
  expect(await decodeBarcode(await barcode(signed))).toEqual(signed);
  const result = await verify(signed);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, status: "unavailable",
    birthRecord: { deceased: false, amended: true, covered: 24 } });
  expect(values(result)).toEqual({
    certificateNumber: "001234567", issuingState: "Oregon", addressLocality: "Olympia", county: "Thurston",
    addressRegion: "Washington", birthDate: "2023-10-05", sex: "Male", givenName: "Riley", additionalName: "Lee",
    familyName: "Green", nameSuffix: "III", p1Label: "Parent", p2Label: "Father", p1FamilyName: "Green",
    p1BirthSurname: "Stone", p1MaidenName: "Smith", p1GivenName: "Robin", p1AdditionalName: "Jean",
    p1AddressRegion: "Ohio", p2FamilyName: "Gray", p2BirthSurname: "Brown", p2MaidenName: "White",
    p2GivenName: "Alex", p2AdditionalName: "James", p2AddressCountry: "Canada",
    registrationDate: "2023-10-06", deceased: "No", amended: "Yes",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("reviews signed positions independently of JSON array order and never promotes missing values to No", async () => {
  const signed = await signRecord();
  const normal = await verify(signed);
  signed.credentialSubject.newborn.parent.reverse();
  const reversed = await verify(signed);
  expect(reversed.proofValid).toBe(true);
  expect(reversed.fields).toEqual(normal.fields);
  const subject = birthRecord();
  delete subject.deceased;
  delete subject.amended;
  delete subject.newborn.birthPlace.county;
  subject.newborn.parent.shift();
  const partial = await verify(await signRecord(subject));
  expect(partial.birthRecord).toEqual({ covered: 16, deceased: null, amended: null });
  expect(values(partial)).toMatchObject({ p2Label: "Father", certificateNumber: "001234567" });
  expect(partial.fields.some(f => /^p1|^(deceased|amended)$/.test(f.id))).toBe(false);
});

it("checks the signature over every record item, the flags and their parent bindings", async () => {
  const signed = await signRecord();
  const subject = signed.credentialSubject;
  const child = subject.newborn;
  const changed = [];
  function collect(node, path = []) {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "object") collect(value, [...path, key]);
      else if (!["type", "parentNumber"].includes(key)) changed.push([...path, key]);
    }
  }
  collect(subject);
  expect(changed).toHaveLength(28);
  for (const path of changed) {
    const copy = structuredClone(signed);
    const item = path.slice(0, -1).reduce((node, key) => node[key], copy.credentialSubject);
    const key = path.at(-1), original = item[key];
    item[key] = typeof original === "boolean" ? !original :
      key.endsWith("Date") ? original.replace("2023", "2022") : original + "X";
    expect(await verify(copy), path.join(".")).toEqual({ proofValid: false });
  }
  child.parent[0].parentNumber = "2";
  child.parent[1].parentNumber = "1";
  expect(await verify(signed)).toEqual({ proofValid: false });
}, 15000);

it("supports the published v1rc4 structured names without assuming a parent number or maiden surname", async () => {
  const subject = birthRecord();
  const { newborn } = subject;
  const parent = newborn.parent[1];
  const rc4 = { type: subject.type, newborn: { type: "Newborn", birthDate: newborn.birthDate,
    givenName: "Ríley", additionalName: "Lee Jane", familyName: "De la Cruz",
    parent: [{ type: "Father", givenName: parent.givenName, familyName: parent.familyName,
      namePriorToMarriage: "Alex Taylor", birthPlace: parent.birthPlace }] } };
  const result = await verify(await signRecord(rc4, { contexts: recordContexts.slice(0, 2) }));
  expect(result.proofValid).toBe(true);
  expect(values(result)).toEqual({ birthDate: "2023-10-05", givenName: "Ríley", additionalName: "Lee Jane",
    familyName: "De la Cruz", parent0GivenName: "Alex", parent0FamilyName: "Gray",
    priorName0: "Alex Taylor", parent0AddressCountry: "Canada" });
  expect(result).not.toHaveProperty("birthRecord");
});

it("keeps unknown terms, unnumbered or duplicated parents and non-boolean flags outside the profile", async () => {
  const signed = await signRecord();
  for (const edit of [
    s => { s.deceased = 0; }, s => { s.amended = "false"; }, s => { s.deceased = null; },
    s => { s.newborn.givenName = "Name\u202e"; }, s => { s.newborn.familyName = ["Multiple"]; },
    s => { s.newborn.birthPlace.county = 123; }, s => { s.newborn.parent[0].parentNumber = "2"; },
    s => { delete s.newborn.parent[0].parentNumber; }, s => { s.newborn.parent[0].parentNumber = "3"; },
    s => { s.newborn.parent[0].type = "Guardian"; }, s => { s.newborn.parent[0].birthPlace = "Oregon"; },
    s => { s.newborn.parent[0].surname = "Unexpected"; }, s => { s.newborn.status = "Deceased"; },
  ]) {
    const candidate = structuredClone(signed);
    edit(candidate.credentialSubject);
    expect(() => readProfile(candidate)).toThrow("Unsupported credential profile");
  }
  signed.credentialSubject.deceased = "false";
  await expect(verify(signed)).rejects.toThrow();
});

it("accepts only the pinned context sequence and keeps the extension out of earlier versions", async () => {
  const [vc, rc4, extension] = recordContexts;
  const original = await signRecord();
  const [rc1, other] = ["https://w3id.org/vital-records/v1rc1", extension + "?v=2"];
  for (const list of [[vc, rc1, extension], [vc, extension, rc4], [vc, extension],
    [vc, rc4, other], [vc, rc4, extension, extension], [vc, rc4, { amended: extension + "#amended" }]]) {
    expect(() => requireContexts({ document: { "@context": list } })).toThrow();
  }
  await expect(documentLoader(other)).rejects.toThrow();
  for (const version of [rc1, rc4]) {
    const legacy = structuredClone(original);
    legacy["@context"] = [vc, version];
    expect(() => readProfile(legacy)).toThrow();
  }
});

it("leaves both flags hidden when the issuer key is unavailable", async () => {
  const signer = disposableKey("did:web:hospital.example:issuer#unavailable");
  const result = await verify(await signRecord(birthRecord(), { signer }));
  expect(result.proofValid).toBeNull();
  expect(result).not.toHaveProperty("birthRecord");
  expect(result).not.toHaveProperty("fields");
});

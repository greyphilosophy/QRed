import { afterEach, expect, it, vi } from "vitest";
import { readFixtureJson } from "../testSupport/fixtureFiles.js";
import { digest } from "../verifier/testSupport/sealingOcrTrace.js";
import { barcode, base45, disposableKey, signCredential } from "./testSupport/barcode.js";
import { barcodeBytes, decodeBarcode, documentLoader, requireContexts } from "./credentialBarcode.js";
import { readProfile } from "./birthProfile.js";
import { verifyBirthCredential } from "./verify.js";
import { decode as unpack, encode as pack } from "cborg";

const vc = "https://www.w3.org/ns/credentials/v2";
const rc1 = "https://w3id.org/vital-records/v1rc1";
const rc4 = "https://w3id.org/vital-records/v1rc4";
afterEach(() => vi.unstubAllGlobals());

async function signedExample(extended = true) {
  const document = readFixtureJson("w3c-birth-certificate", "example-1-unsigned.jsonld");
  document["@context"] = [vc, rc4];
  if (extended) {
    document.credentialSubject.newborn.sex = "M";
    document.credentialSubject.certificateNumber = "00123";
    document.credentialSubject.registrationDate = "2023-10-06T11:22:33Z";
  }
  return signCredential(disposableKey(), document, { type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019",
    proofPurpose: "assertionMethod", created: "2026-01-01T00:00:00Z" });
}

it("pins every scoped term from the published NAPHSIS v1rc4 context", async () => {
  const { document } = await documentLoader(rc4);
  const sorted = JSON.stringify(document, (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  expect(digest(sorted)).toBe("676289b13189e6eac9bc675cdaba4dc386dc7fd9740b4faef7a233c77e9cf84c");
});

it("verifies signed v1rc4 birth data locally and keeps the issuer and status unconfirmed", async () => {
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected fetch"); }));
  const credential = await signedExample();
  const text = await barcode(credential);
  expect(await decodeBarcode(text)).toEqual(credential);
  const result = await verifyBirthCredential(text, null);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, status: "unavailable",
    credentialType: "BirthCertificateCredential" });
  expect(Object.fromEntries(result.fields.map(f => [f.id, f.value]))).toEqual({
    name: "Tim Doe", birthDate: "2023-10-05", gender: "Male", sex: "M",
    certificateNumber: "00123", registrationDate: "2023-10-06", certificationDate: "2023-09-30",
    streetAddress: "123 Hospital Rd", addressLocality: "Utopia Town", addressRegion: "Utopolis",
    postalCode: "12345", addressCountry: "Utopia", parent0: "Jane Doe", priorName0: "Jane Smith", parent1: "John Doe",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("requires the right version for proof verification even when both versions accept the fields", async () => {
  const credential = await signedExample(false);
  expect((await verifyBirthCredential(await barcode(credential), null)).proofValid).toBe(true);
  credential["@context"][1] = rc1;
  expect(await verifyBirthCredential(await barcode(credential), null)).toEqual({ proofValid: false });
});

it("withholds review when a signed v1rc4 value changes, including an undisplayed time", async () => {
  const original = await signedExample();
  for (const edit of [
    subject => { subject.certificateNumber = "00124"; },
    subject => { subject.registrationDate = "2023-10-06T11:22:34Z"; },
    subject => { subject.newborn.sex = "F"; },
    subject => { subject.newborn.parent[0].name = "Jana Doe"; },
  ]) {
    const changed = structuredClone(original);
    edit(changed.credentialSubject);
    expect(await verifyBirthCredential(await barcode(changed), null)).toEqual({ proofValid: false });
  }
});

it("rejects new fields on v1rc1 and unsupported claims on v1rc4", async () => {
  const original = await signedExample();
  for (const edit of [
    subject => { subject.registrationDate = "2023-02-29T00:00:00Z"; },
    subject => { subject.certificateNumber = 123; },
    subject => { subject.newborn.sex = ["M"]; },
    subject => { subject.newborn.birthWeight = "100"; },
  ]) {
    const candidate = structuredClone(original);
    edit(candidate.credentialSubject);
    expect(() => readProfile(candidate)).toThrow("Unsupported credential profile");
  }
  const legacy = await signedExample(false);
  legacy["@context"][1] = rc1;
  for (const edit of [
    subject => { subject.certificateNumber = "123"; },
    subject => { subject.registrationDate = "2023-10-06T00:00:00Z"; },
    subject => { subject.newborn.sex = "M"; },
  ]) {
    const candidate = structuredClone(legacy);
    edit(candidate.credentialSubject);
    expect(() => readProfile(candidate)).toThrow("Unsupported credential profile");
  }
});

it("blocks unfamiliar, mixed and reordered contexts before loading any remote document", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const bytes = barcodeBytes(await barcode(await signedExample()));
  const root = unpack(bytes.slice(5), { useMaps: true });
  const unknown = rc4 + "?other";
  await expect(documentLoader(unknown)).rejects.toThrow();
  for (const list of [[vc, unknown], [vc, rc1, rc4], [rc4, vc], [vc, rc4, rc4]]) {
    expect(() => requireContexts({ document: { "@context": list } })).toThrow();
    root.set(1, list);
    await expect(verifyBirthCredential(base45([...bytes.slice(0, 5), ...pack(root)]))).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

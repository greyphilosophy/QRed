import { expect, it } from "vitest";
import { barcode, disposableKey, paperBarcode } from "./testSupport/barcode.js";
import { barcodeBytes, decodeBarcode } from "./credentialBarcode.js";
import { readProfile } from "./birthProfile.js";
import { verifyBirthCredential } from "./verify.js";

const termsFor = names => Object.fromEntries(names.map(name => [name, "https://example.org/" + name]));

it("keeps every field in a wide signed record and checks the last one for tampering", async () => {
  const subject = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["item" + i, "R" + i]));
  const text = await paperBarcode(disposableKey(), subject, termsFor(Object.keys(subject)));
  const result = await verifyBirthCredential(text, null);
  expect(result).toMatchObject({ generic: true, proofValid: true, issuerTrusted: false });
  expect(result.fields).toHaveLength(40);
  expect(Object.fromEntries(result.fields.map(f => [f.label, f.value]))).toEqual(subject);

  const changed = await decodeBarcode(text);
  changed.credentialSubject[result.fields.at(-1).label] = "R99";
  expect(await verifyBirthCredential(await barcode(changed), null)).toEqual({ proofValid: false });
});

it("retains repeated names on distinct paths when hundreds of short values fit in one barcode", async () => {
  const names = Array.from("abcdefghijklmnop");
  const group = Object.fromEntries(names.map(key => [key, key]));
  const section = Object.fromEntries(names.map(key => [key, group]));
  const text = await paperBarcode(disposableKey(), { a: section, b: section }, termsFor(names));
  const result = await verifyBirthCredential(text, null);
  expect(result.proofValid).toBe(true);
  expect(result.fields).toHaveLength(512);
  expect(new Set(result.fields.map(field => field.id)).size).toBe(512);
  expect(result.fields).toContainEqual(expect.objectContaining({ label: "b · p · p", value: "p" }));
});

it("bounds the encoded barcode separately from the number of fields in a decoded subject", async () => {
  const credential = await decodeBarcode(await paperBarcode());
  const names = Array.from({ length: 33 }, (_, i) => "f" + i);
  const group = Object.fromEntries(names.map(key => [key, "X"]));
  credential["@context"][1] = termsFor(names);
  credential.credentialSubject = Object.fromEntries(names.map(key => [key, group]));
  expect(readProfile(credential).fields).toHaveLength(33 * 33);
  const oversized = await barcode(credential);
  expect(oversized.length).toBeGreaterThan(4296);
  expect(() => barcodeBytes(oversized)).toThrow();
});

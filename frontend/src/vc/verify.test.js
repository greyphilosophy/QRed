import { Buffer } from "node:buffer";
import { generateKeyPairSync, sign } from "node:crypto";
import { encode } from "@digitalbazaar/cborld";
import { cryptosuite } from "@digitalbazaar/ecdsa-rdfc-2019-cryptosuite";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { decode as unbase58, encode as base58 } from "base58-universal";
import { decode as unpack, encode as pack } from "cborg";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { scanQrImage } from "../qr/scanQrImage.js";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { digest } from "../verifier/testSupport/sealingOcrTrace.js";
import { barcodeBytes, decodeBarcode, documentLoader } from "./credentialBarcode.js";
import { verifyBirthCredential } from "./verify.js";
import trustedIssuers from "./trustedBirthIssuers.json" with { type: "json" };

let example, credential;
beforeAll(async () => {
  const image = await loadImage(readFixture("w3c-birth-certificate", "example-1-qr.gif"));
  const { width, height } = image;
  const ctx = createCanvas(width, height).getContext("2d");
  ctx.drawImage(image, 0, 0);
  example = scanQrImage(ctx.getImageData(0, 0, width, height).data, width, height).data;
  credential = await decodeBarcode(example);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function base45(bytes) {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
  let text = "VC1-R";
  for (let i = 0; i < bytes.length; i += 2) {
    const pair = i + 1 < bytes.length;
    let value = pair ? bytes[i] * 256 + bytes[i + 1] : bytes[i];
    for (let n = 0; n < (pair ? 3 : 2); ++n) {
      text += alphabet[value % 45];
      value = Math.floor(value / 45);
    }
  }
  return text;
}

async function barcode(jsonldDocument) {
  return base45(await encode({ jsonldDocument, documentLoader, registryEntryId: 1 }));
}

it("validates the published QR itself offline, without trusting the fictional hospital or implying a status check", async () => {
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network access"); }));
  expect(barcodeBytes(example)).toHaveLength(484);
  const result = await verifyBirthCredential(example);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, status: "unavailable",
    issuer: "https://hospital.example/issuer", keyId: "did:key:zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR" });
  expect(Object.fromEntries(result.fields.map(field => [field.id, field.value]))).toEqual({
    name: "Tim Doe", birthDate: "2023-10-05", gender: "Male", streetAddress: "123 Hospital Rd",
    addressLocality: "Utopia Town", addressRegion: "Utopolis", postalCode: "12345", addressCountry: "Utopia",
    parent0: "Jane Doe", priorName0: "Jane Smith", parent1: "John Doe",
  });
  await expect(documentLoader("https://hospital.example/issuer")).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("pins both offline vocabularies, including terms absent from this credential that affect CBOR-LD numbering", async () => {
  function sortKeys(_, value) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
  }
  const hashes = await Promise.all(credential["@context"].map(async url =>
    digest(JSON.stringify((await documentLoader(url)).document, sortKeys))));
  expect(hashes).toEqual(["b463c8d6a066214123ddd9827b135e1b50e1fc73322cc52a9b12a4f1fc7d86cf",
    "39d69038dbd260e20121f4ea7b0df6e7a56c18814dbf475fd3745f3461456470"]);
});

it.each([
  ["birth year", c => { c.credentialSubject.newborn.birthDate = "2022-10-05T14:29:00Z"; }],
  ["undisplayed time", c => { c.credentialSubject.newborn.birthDate = "2023-10-05T14:29:01Z"; }],
  ["parent", c => { c.credentialSubject.newborn.parent[0].name = "Jana Doe"; }],
  ["issuer", c => { c.issuer = "https://other.example/issuer"; }],
  ["proof date", c => { c.proof.created = "2026-11-29T15:20:16Z"; }],
  ["signature", c => {
    const bytes = unbase58(c.proof.proofValue.slice(1));
    bytes[0] ^= 1;
    c.proof.proofValue = "z" + base58(bytes);
  }],
])("returns no review values after tampering with the %s", async (_, change) => {
  const changed = structuredClone(credential);
  change(changed);
  expect(await verifyBirthCredential(await barcode(changed))).toEqual({ proofValid: false });
});

it("requires the exact issuer AND key, with valid dates, even for a correctly signed replacement", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const multikey = "z" + base58(Uint8Array.of(0x80, 0x24, 2 | (Buffer.from(y, "base64url").at(-1) & 1),
    ...Buffer.from(x, "base64url")));
  const keyId = "did:key:" + multikey;
  const { proof, ...document } = structuredClone(credential);
  document.issuer = "https://registrar.example/";
  document.credentialSubject.newborn.name = "Avery Example";
  document.validUntil = "2027-01-01T00:00:00Z";
  proof.verificationMethod = keyId;
  const config = { "@context": document["@context"], ...proof };
  delete config.proofValue;
  const hash = async value => digest(await cryptosuite.canonize(value, { documentLoader }));
  const message = Buffer.from(await hash(config) + await hash(document), "hex");
  proof.proofValue = "z" + base58(sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }));
  const text = await barcode({ ...document, proof });
  const { issuer } = document;
  expect(await verifyBirthCredential(text)).toMatchObject({ proofValid: true, issuerTrusted: false });
  const previous = trustedIssuers.length;
  try {
    trustedIssuers.push({ issuer, keyId: credential.proof.verificationMethod }, { issuer: credential.issuer, keyId });
    expect((await verifyBirthCredential(text)).issuerTrusted).toBe(false);
    trustedIssuers.push({ issuer, keyId });
    expect(await verifyBirthCredential(text)).toMatchObject({ proofValid: true, issuerTrusted: true, status: "unavailable" });
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    expect(await verifyBirthCredential(text)).toMatchObject({ proofValid: true, issuerTrusted: false, expired: true });
    vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
    expect(await verifyBirthCredential(text)).toMatchObject({ proofValid: true, issuerTrusted: false, notYetValid: true });
  } finally { trustedIssuers.splice(previous); }
});

it.each([
  ["suite", c => { c.proof.cryptosuite = "ecdsa-xi-2023"; }],
  ["purpose", c => { c.proof.proofPurpose = "authentication"; }],
  ["status", c => { c.credentialStatus = { id: "https://status.example/42" }; }],
  ["invalid date", c => { c.credentialSubject.newborn.birthDate = "2023-02-30T00:00:00Z"; }],
  ["hidden controls", c => { c.credentialSubject.newborn.name = "A\u202eB"; }],
  ["unrecognized field", c => { c.credentialSubject.newborn.county = "Other"; }],
])("rejects an unsupported %s instead of silently dropping it", async (_, change) => {
  const changed = structuredClone(credential);
  change(changed);
  const text = await barcode(changed);
  await expect(verifyBirthCredential(text)).rejects.toThrow();
});

it("preserves Base45 spaces and rejects malformed groups, overflows, and oversized inputs", () => {
  expect(barcodeBytes("VC1-RBB8")).toEqual(Uint8Array.of(65, 66));
  expect(barcodeBytes("VC1-R 0")).toEqual(Uint8Array.of(36));
  for (const text of ["VC1-R", "VC1-R0", "VC1-R::", "VC1-R:::", "VC1-R0a0", "VC1-R" + "0".repeat(4293), "VC1-U00"]) {
    expect(() => barcodeBytes(text)).toThrow();
  }
});

it("refuses external and nested contexts, duplicate terms and malformed envelopes before any network lookup", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const bytes = barcodeBytes(example), prefix = bytes.slice(0, 5);
  const read = () => unpack(bytes.slice(5), { useMaps: true });
  const malformed = [bytes.slice(0, -1), [...bytes, 0], [...prefix.slice(0, 4), 2, ...bytes.slice(5)],
    [...prefix, 0xa2, 1, 0x80, 1, 0x80]];
  for (const change of [
    root => root.get(1).push("https://attacker.example/"),
    root => root.get(304).set(1, credential["@context"]),
    root => root.set(156, 118),
    root => root.set("__proto__", 0),
    root => root.set(500, [[[[[[[[[1]]]]]]]]]),
  ]) {
    const root = read();
    change(root);
    malformed.push([...prefix, ...pack(root)]);
  }
  for (const invalid of malformed) await expect(verifyBirthCredential(base45(invalid))).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

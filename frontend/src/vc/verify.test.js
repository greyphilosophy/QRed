import { barcode, base45, dates, disposableKey, paperBarcode, signDocument } from "./testSupport/barcode.js";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { decode as unbase58, encode as base58 } from "base58-universal";
import { decode as unpack, encode as pack } from "cborg";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { scanQrImage } from "../qr/scanQrImage.js";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { digest } from "../verifier/testSupport/sealingOcrTrace.js";
import { barcodeBytes, decodeBarcode, documentLoader } from "./credentialBarcode.js";
import { isExampleCredential } from "../verifier/testSigners.js";
import { verifyBirthCredential } from "./verify.js";
import { credentialPlan, publishedKey } from "./issuerKey.js";
import { validateSnapshot } from "../registry/protocol.js";
import { assessIssuer } from "./authorization.js";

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

it("validates the published QR itself offline, without trusting the fictional hospital or implying a status check", async () => {
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network access"); }));
  expect(barcodeBytes(example)).toHaveLength(484);
  const result = await verifyBirthCredential(example);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, status: "unavailable",
    issuer: "https://hospital.example/issuer", keyId: "did:key:zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR" });
  expect(isExampleCredential(result)).toBe(true);
  expect(isExampleCredential({ ...result, proofValid: false })).toBe(false);
  expect(isExampleCredential({ ...result, publicKeyMultibase: result.publicKeyMultibase.slice(0, -1) })).toBe(false);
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

const issuerId = "https://registrar.example/";
const webId = "did:web:fictional-records.gov:vital:records";
function issuerRecord(key, changes) {
  return { id: issuerId, organization: "Fictional Records", domain: "registrar.example", jurisdiction: "Utopia",
    credentialTypes: ["BirthCertificateCredential"], ...dates, state: "active", keys: [key], ...changes };
}

function snapshot(...issuers) {
  const date = delta => new Date(Date.now() + delta).toISOString();
  return validateSnapshot({ schema: 1, authority: "fictional", version: 1, issuedAt: date(-1000),
    refreshAfter: date(3600000), expiresAt: date(7200000), issuers });
}

async function signedBarcode({ key, privateKey }, issuer = issuerId, created = credential.proof.created) {
  const { proof, ...document } = structuredClone(credential);
  document.issuer = issuer;
  document.credentialSubject.newborn.name = "Avery Example";
  document.validUntil = "2027-01-01T00:00:00Z";
  proof.created = created;
  return signDocument({ key, privateKey }, document, proof);
}

function setClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
}

it("does not give a valid birth credential QRed account trust by claiming qred.org", async () => {
  setClock();
  const text = await signedBarcode(disposableKey(), "https://qred.org");
  expect(await verifyBirthCredential(text)).toMatchObject({
    proofValid: true, recognized: false, issuerTrusted: false, reason: "unavailable",
  });
});

it("requires the exact issuer AND key, with valid dates, even for a correctly signed replacement", async () => {
  setClock();
  const signer = disposableKey(), stranger = disposableKey();
  const text = await signedBarcode(signer);
  const issuer = issuerRecord(signer.key);
  expect(await verifyBirthCredential(text)).toMatchObject({ proofValid: true, issuerTrusted: false, reason: "unavailable" });
  // The same public key under another issuer on the same domain cannot authorize this claim.
  const other = issuerRecord(signer.key, { id: issuerId + "other" });
  expect(await verifyBirthCredential(text, snapshot(other))).toMatchObject({
    proofValid: true, issuerTrusted: false, recognized: false, reason: "unknown",
  });
  expect(await verifyBirthCredential(text, snapshot(issuerRecord(stranger.key), other))).toMatchObject({
    proofValid: true, issuerTrusted: false, recognized: true, reason: "key",
  });
  const result = await verifyBirthCredential(text, snapshot(issuer));
  expect(result).toMatchObject({ proofValid: true, recognized: true, issuerTrusted: true,
    organization: "Fictional Records", credentialType: "BirthCertificateCredential", reason: "authorized", status: "unavailable" });
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  expect(await verifyBirthCredential(text, snapshot(issuer))).toMatchObject({
    proofValid: true, issuerTrusted: false, expired: true, reason: "credential-dates",
  });
  vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
  expect(await verifyBirthCredential(text, snapshot(issuer))).toMatchObject({
    proofValid: true, issuerTrusted: false, notYetValid: true, reason: "credential-dates",
  });
});

it("preserves proof and credential status independently of authorization scope, state, dates and freshness", async () => {
  setClock();
  const signer = disposableKey(), { key } = signer;
  const text = await signedBarcode(signer);
  const active = issuerRecord(key, { credentialTypes: ["DeathCertificateCredential", "BirthCertificateCredential"] });
  const current = snapshot(active);
  const result = await verifyBirthCredential(text, current);
  expect(result.issuerTrusted).toBe(true);
  for (const [changes, reason] of [
    [{ credentialTypes: ["DeathCertificateCredential"] }, "type"],
    [{ state: "suspended" }, "suspended"], [{ state: "revoked" }, "revoked"],
    [{ keys: [{ ...key, state: "revoked" }] }, "key-revoked"],
    [{ effectiveAt: "2026-11-30T15:20:17Z" }, "dates"], [{ expiresAt: "2026-12-01T00:00:00Z" }, "dates"],
    [{ keys: [{ ...key, effectiveAt: "2026-11-30T15:20:17Z" }] }, "dates"],
    [{ keys: [{ ...key, expiresAt: "2026-12-01T00:00:00Z" }] }, "dates"],
  ]) {
    const next = snapshot(issuerRecord(key, changes));
    expect(await verifyBirthCredential(text, next)).toMatchObject({
      proofValid: true, recognized: true, issuerTrusted: false, reason, status: "unavailable",
    });
    expect(assessIssuer(result, next)).toMatchObject({ issuerTrusted: false, reason });
  }
  for (const [date, reason] of [[current.refreshAfter, "listed"], [current.expiresAt, "expired"]]) {
    vi.setSystemTime(new Date(date));
    expect(await verifyBirthCredential(text, current)).toMatchObject({ proofValid: true, issuerTrusted: false, reason });
  }
});

it("uses only the exact local did:web method, without online resolution or reusing authorization after a key change", async () => {
  setClock();
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network access"); }));
  const signer = disposableKey(webId + "#key-1");
  const record = issuerRecord(signer.key, { id: webId, domain: "fictional-records.gov" });
  const text = await signedBarcode(signer, webId);
  const result = await verifyBirthCredential(text, snapshot(record));
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: true, issuer: webId, keyId: signer.key.id });
  const replaced = snapshot({ ...record, keys: [disposableKey(signer.key.id).key] });
  expect(await verifyBirthCredential(text, replaced)).toEqual({ proofValid: false });
  // A review already on screen was verified with the previous material under this same identifier.
  expect(assessIssuer(result, replaced)).toMatchObject({ issuerTrusted: false, reason: "key" });
  const differentFragment = { ...signer.key, id: webId + "#key-2" };
  for (const missing of [null, snapshot({ ...record, keys: [differentFragment] })]) {
    expect(await verifyBirthCredential(text, missing)).toEqual({ proofValid: null, issuer: webId, keyId: signer.key.id });
  }
  expect(await verifyBirthCredential(await signedBarcode(signer, webId + ":other"), snapshot(record)))
    .toEqual({ proofValid: null, issuer: webId + ":other", keyId: signer.key.id });
  expect(fetch).not.toHaveBeenCalled();
});

it("checks historical signatures after rotation while authorizing only the new key", async () => {
  setClock();
  const old = disposableKey(webId + "#old"), next = disposableKey(webId + "#new");
  const transition = "2026-11-30T16:00:00Z";
  const rotated = snapshot(issuerRecord(old.key, { id: webId, domain: "fictional-records.gov", keys: [
    { ...old.key, state: "retired", expiresAt: transition }, { ...next.key, effectiveAt: transition },
  ] }));
  // The holder of a retired key could backdate the proof. A matching signature still has historical value.
  for (const [signer, time, reason] of [
    [old, credential.proof.created, "retired"], [old, transition, "dates"],
    [next, credential.proof.created, "dates"], [next, transition, "authorized"],
  ]) {
    expect(await verifyBirthCredential(await signedBarcode(signer, webId, time), rotated)).toMatchObject({
      proofValid: true, recognized: true, issuerTrusted: reason === "authorized", reason,
    });
  }
});

it("rejects malformed web identifiers before lookup and keeps untrusted resource names offline", async () => {
  vi.stubGlobal("fetch", vi.fn());
  for (const id of ["did:web:127.0.0.1", "did:web:example.gov%3A8080", "did:web:foo@evil.gov",
    "did:web:example.gov:..", "did:web:example.gov?status", "did:web:example.gov/path"]) {
    const changed = structuredClone(credential);
    changed.issuer = id;
    await expect(verifyBirthCredential(await barcode(changed))).rejects.toThrow();
    changed.issuer = webId;
    changed.proof.verificationMethod = id + "#key";
    await expect(verifyBirthCredential(await barcode(changed))).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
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

const cheqdId = "did:cheqd:mainnet:194f52e8-5e1b-49f0-b396-3b0bddbd5304";
const externalKey = ({ id, publicKeyMultibase }) => ({ id, publicKey: publicKeyMultibase, algorithm: "P-256" });

it.each([webId, cheqdId])("checks an exact assertion key for %s without granting QRed authority", async issuer => {
  setClock();
  const signer = disposableKey(issuer + "#one"), key = externalKey(signer.key);
  const text = await signedBarcode(signer, issuer);
  const pending = await verifyBirthCredential(text, null);
  expect(pending).toEqual({ proofValid: null, issuer, keyId: key.id });
  expect(credentialPlan(pending, null)).toMatchObject({ did: issuer, keyId: key.id });
  // A source that supplies conflicting material under the same method cannot choose by ordering.
  const conflict = externalKey(disposableKey(key.id).key);
  for (const keys of [[key, conflict], [conflict, key]]) {
    expect(await verifyBirthCredential(text, null, keys)).toEqual(pending);
  }
  const result = await verifyBirthCredential(text, null, [key]);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, recognized: false });
  expect(result.fields[0].value).toBe("Avery Example");
  for (const other of [{ ...key, id: issuer + "#two" }, { ...key, algorithm: "Ed25519" }]) {
    expect(await verifyBirthCredential(text, null, [other])).toEqual(pending);
  }
  const changed = await decodeBarcode(text);
  changed.credentialSubject.newborn.birthDate = "2022-10-05T14:29:00Z";
  expect(await verifyBirthCredential(await barcode(changed), null, [key])).toEqual({ proofValid: false });
});

it("keeps issuer conflicts, known keys and locally excluded material out of external lookup", async () => {
  setClock();
  const signer = disposableKey(webId + "#one"), key = externalKey(signer.key);
  const text = await signedBarcode(signer, webId);
  const missing = await verifyBirthCredential(text, null);
  const record = issuerRecord(disposableKey(webId + "#two").key, { id: webId, domain: "fictional-records.gov" });
  expect(credentialPlan({ ...missing, issuer: webId + ":other" }, null)).toBeNull();
  for (const state of ["active", "revoked", "suspended"]) {
    const local = snapshot({ ...record, state });
    expect(credentialPlan(missing, local)).toBeNull();
    expect(await verifyBirthCredential(text, local, [key])).toEqual(missing);
  }
  // An external source may return the same material under another ID after compromise.
  const alias = { ...signer.key, id: "did:key:" + key.publicKey, state: "revoked" };
  expect(await verifyBirthCredential(text, snapshot(issuerRecord(alias)), [key])).toEqual(missing);
  const wrongKey = snapshot({ ...record, keys: [disposableKey(key.id).key] });
  expect(await verifyBirthCredential(text, wrongKey, [key])).toEqual({ proofValid: false });
});

it("matches an embedded birth key only under the exact issuer DID, preserving the issuer path", async () => {
  const signed = await verifyBirthCredential(example, null);
  const did = "did:web:hospital.example:issuer";
  const plan = credentialPlan(signed, null);
  expect(plan).toMatchObject({ did, keyId: "" });
  const key = { algorithm: "P-256", id: did + "#one", publicKey: signed.publicKeyMultibase };
  expect(await publishedKey(signed, null, [key], plan)).toMatchObject({ publicKey: key.publicKey, source: { id: key.id } });
  expect(await publishedKey(signed, null, [{ ...key, id: "did:web:hospital.example#one" }], plan)).toBeUndefined();
  expect(await publishedKey(signed, null, [{ ...key, publicKey: disposableKey().key.publicKeyMultibase }], plan)).toBeUndefined();
  expect(await publishedKey(signed, null, [key, { ...key, id: did + "#two" }], plan)).toBeUndefined();
  for (const issuer of ["https://host.example/?query", "https://host.example/secret:id", "https://host.example:444"]) {
    expect(credentialPlan({ ...signed, issuer }, null)).toBeNull();
  }
});

it("checks unfamiliar text claims offline without inheriting a birth issuer's authorization", async () => {
  setClock();
  vi.stubGlobal("fetch", vi.fn());
  const signer = disposableKey();
  const text = await paperBarcode(signer);
  const record = issuerRecord(signer.key, { id: "https://hospital.example/issuer", domain: "hospital.example" });
  const result = await verifyBirthCredential(text, snapshot(record));
  expect(result).toMatchObject({ generic: true, proofValid: true, issuerTrusted: false, reason: "type",
    credentialType: "https://example.org/PermitCredential" });
  expect(result.fields).toHaveLength(2);
  expect(result.fields).toContainEqual(expect.objectContaining({
    label: "familyName", value: "Doe", aliases: expect.arrayContaining(["family name", "surname"]),
  }));
  expect(result.fields).toContainEqual(expect.objectContaining({ label: "permitCode", value: "A123" }));
  const changed = await decodeBarcode(text);
  changed.credentialSubject.familyName = "Poe";
  expect(await verifyBirthCredential(await barcode(changed))).toEqual({ proofValid: false });
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps separate paths to repeated text fields and withholds them without a verification key", async () => {
  const subject = { holder: { familyName: "Doe" }, agent: { familyName: "Doe" } };
  const { fields } = await verifyBirthCredential(await paperBarcode(disposableKey(), subject), null);
  expect(new Set(fields.map(f => f.id)).size).toBe(2);
  expect(fields.map(f => f.label).sort()).toEqual(["agent · familyName", "holder · familyName"]);
  const text = await paperBarcode(disposableKey("did:web:hospital.example:issuer#one"), subject);
  const unchecked = await verifyBirthCredential(text, null);
  expect(unchecked.proofValid).toBeNull();
  expect(unchecked).not.toHaveProperty("fields");
});

it("rejects context tricks, ambiguous claims and known-profile substitutions before generic review", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const text = await paperBarcode();
  const bytes = barcodeBytes(text);
  for (const [key, value] of [["@import", "https://example.org/remote"], ["@vocab", "https://example.org/"],
    ["familyName", "https://schema.org/other"], ["familyName", "@id"], ["proof", "https://example.org/proof"],
    ["constructor", "https://example.org/constructor"], ["__proto__", "https://example.org/__proto__"],
    ["other", new Map([["@context", "https://example.org/"]])], ["BirthCertificateCredential", "https://w3id.org/vital-records#BirthCertificateCredential"]]) {
    const root = unpack(bytes.slice(5), { useMaps: true });
    root.get(1)[1].set(key, value);
    await expect(verifyBirthCredential(base45([...bytes.slice(0, 5), ...pack(root)]))).rejects.toThrow();
  }
  for (const change of [
    c => { c.type[1] = "https://w3id.org/vital-records#BirthCertificateCredential"; },
    c => { c.credentialSubject.familyName = ["Doe", "Other"]; },
    c => { c.credentialSubject.familyName = "D\u202eoe"; },
    c => { c.credentialSubject = {}; },
    c => { c.credentialSubject = { holder: { holder: { holder: { holder: { familyName: "Doe" } } } } }; },
    c => { c.credentialStatus = { id: "https://example.org/status" }; },
  ]) {
    const changed = await decodeBarcode(text);
    change(changed);
    await expect(verifyBirthCredential(await barcode(changed))).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

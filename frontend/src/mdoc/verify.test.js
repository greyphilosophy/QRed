import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { fromBER, Integer, OctetString, PrintableString } from "asn1js";
import { decode, encode, Tagged } from "cborg";
import { AttributeTypeAndValue, Certificate, CertificateRevocationList, Extension, ExtKeyUsage, RelativeDistinguishedNames } from "pkijs";
import { afterEach, expect, it, vi } from "vitest";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { readCbor } from "./cbor.js";
import { checkDocumentSigner } from "./certificates.js";
import { RevokedSignerError, signerRevocation } from "./signerRevocation.js";
import * as stateMdl from "./stateMdl.js";
import * as mobileTrustData from "./mobileTrustData.js";
import { verifyMdoc, MAX_MDOC_BYTES } from "./verify.js";

const namespace = "org.iso.18013.5.1";
const docType = namespace + ".mDL";
const now = Date.parse("2021-01-01T00:00:00Z");
const fixture = name => Buffer.from(readFixture("iso-mdoc", name).toString(), "base64");
const response = fixture("annex-d-response.b64");
const root = fixture("utopia-iaca.b64");
const anchor = {
  issuer: "Fictional Utopia",
  certificate: root.toString("base64"),
  docType,
  namespaces: [namespace],
};
const parse = bytes => decode(bytes, { useMaps: true, tags: Tagged.preserve(0, 18, 24, 1004) });

function example() {
  const envelope = parse(new Uint8Array(response));
  const document = envelope.get("documents")[0];
  const signed = document.get("issuerSigned");
  const items = signed.get("nameSpaces").get(namespace);
  const auth = signed.get("issuerAuth");
  return { envelope, document, signed, items, auth };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("checks the published Annex D DeviceResponse offline with no trusted issuer installed", async () => {
  const network = vi.fn(() => { throw Error("Unexpected request"); });
  vi.stubGlobal("fetch", network);
  const result = await verifyMdoc(response, { now });
  expect(result).toMatchObject({ docType, issuerTrusted: false, issuerName: null, deviceAuthenticated: false, testSigner: true });
  expect(result.issuerSource).toBeUndefined();
  expect(result.fields).toEqual(expect.arrayContaining([
    { namespace, identifier: "family_name", value: "Doe" },
    { namespace, identifier: "document_number", value: "123456789" },
    { namespace, identifier: "issue_date", value: "2019-10-20" },
  ]));
  expect(network).not.toHaveBeenCalled();
});

it("recognizes the document signer under its independently pinned IACA and permitted scope", async () => {
  const result = await verifyMdoc(response, { now, trustAnchors: [anchor] });
  expect(result).toMatchObject({ issuerTrusted: true, issuerName: anchor.issuer });
  expect(result.issuerSource).toBeUndefined();
});

function subject(name, state) {
  return new RelativeDistinguishedNames({ typesAndValues: [
    ["2.5.4.3", name], ["2.5.4.6", "US"], ["2.5.4.8", state],
  ].map(([type, value]) => new AttributeTypeAndValue({ type, value: new PrintableString({ value }) })) });
}

// Issue a disposable chain for the Annex D public key, preserving the real signed MSO and disclosures.
async function enrolledExample(state = "US-AZ", { serial, usage, purpose } = {}) {
  const { envelope, auth } = example();
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const iaca = new Certificate({ schema: fromBER(root).result });
  iaca.subject = iaca.issuer = subject("Fictional IACA", state);
  if (usage) iaca.extensions.find(ext => ext.extnID === "2.5.29.15").extnValue = new OctetString({ valueHex: usage });
  if (purpose) iaca.extensions.push(new Extension({
    extnID: "2.5.29.37", critical: purpose.critical,
    extnValue: new ExtKeyUsage({ keyPurposes: purpose.keyPurposes }).toSchema().toBER(),
  }));
  await iaca.subjectPublicKeyInfo.importKey(keys.publicKey);
  await iaca.sign(keys.privateKey, "SHA-256");
  const leaf = new Certificate({ schema: fromBER(auth[1].get(33)).result });
  leaf.subject = subject("Fictional signer", state);
  if (serial) leaf.serialNumber = new Integer({ valueHex: serial });
  leaf.issuer = iaca.subject;
  await leaf.sign(keys.privateKey, "SHA-256");
  auth[1].set(33, new Uint8Array(leaf.toSchema().toBER()));
  const ski = iaca.extensions.find(ext => ext.extnID === "2.5.29.14").parsedValue.valueBlock.valueHexView;
  const base64 = Buffer.from(iaca.toSchema().toBER()).toString("base64");
  const pem = base64.slice(0, 64) + "\r\n" + base64.slice(64);
  const entry = {
    name: "Arizona Department of Transportation", entity_type: "government",
    issuer_id: "x509_aki:" + Buffer.from(ski).toString("base64url"),
    certificates: [{ format: "pem", source: "https://azmvdnow.gov/certificates/",
      data: "-----BEGIN CERTIFICATE-----\n" + pem + "\n-----END CERTIFICATE-----" }],
  };
  return { envelope, auth, entry, certificate: base64 };
}

it("attributes only one verified state IACA chain to its bundled release offline", async () => {
  const { envelope, auth, entry, certificate } = await enrolledExample();
  const network = vi.fn(() => { throw Error("Unexpected request"); });
  vi.stubGlobal("fetch", network);
  const list = vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([entry]);
  const { version, publishedAt, checkedAt } = mobileTrustData.trustRelease;
  const bytes = encode(envelope);
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject({
    issuerTrusted: true, issuerName: entry.name,
    issuerSource: { provider: "Universal Verify", version, publishedAt, checkedAt, source: entry.certificates[0].source,
      certificateSha256: createHash("sha256").update(Buffer.from(certificate, "base64")).digest("hex") },
  });
  const unknown = { issuerTrusted: false, issuerName: null };
  await expect(verifyMdoc(bytes, { now, trustAnchors: [] })).resolves.toMatchObject(unknown);
  list.mockReturnValue([entry, entry]);
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject(unknown);
  list.mockReturnValue([{ ...entry, issuer_id: "x509_aki:" + "A".repeat(27) }]);
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject(unknown);
  list.mockReturnValue([entry]);
  const leaf = auth[1].get(33);
  leaf[leaf.length - 1] ^= 1;
  const result = await verifyMdoc(encode(envelope), { now });
  expect(result).toMatchObject(unknown);
  expect(result.issuerSource).toBeUndefined();
  expect(network).not.toHaveBeenCalled();
});

it("uses the direct state source when the same certificate also appears in Universal Verify", async () => {
  const { envelope, entry, certificate } = await enrolledExample("US-GA");
  const bytes = encode(envelope);
  const ga = mobileTrustData.stateAuthorities.find(row => row.province === "US-GA");
  const sha256 = createHash("sha256").update(Buffer.from(certificate, "base64")).digest("hex");
  const record = { ...ga, certificate, sha256, issuerId: entry.issuer_id };
  const states = vi.spyOn(mobileTrustData, "stateAuthorities", "get").mockReturnValue([record]);
  const list = vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([]);
  const network = vi.fn(() => { throw Error("Unexpected request"); });
  vi.stubGlobal("fetch", network);
  const known = { issuerTrusted: true, issuerName: ga.issuer,
    issuerSource: { provider: ga.issuer, source: ga.source, publishedMonth: ga.publishedMonth, sha256 } };
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject(known);
  await expect(verifyMdoc(bytes, { now, trustAnchors: [] })).resolves.toMatchObject({ issuerTrusted: false });
  // Repeating one state pin in another directory must not make the chain ambiguous.
  list.mockReturnValue([{ ...entry, name: ga.issuer, certificates: [{ ...entry.certificates[0], source: ga.source }] }]);
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject(known);
  list.mockReturnValue([]);
  states.mockReturnValue([{ ...record, sha256: ga.sha256 }]);
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject({ issuerTrusted: false });
  expect(network).not.toHaveBeenCalled();
});

it.each([["US-OH", 0], ["US-PR", 0], ["US-OH", 0x80]])(
  "limits nine-bit Key Usage to pinned %s authorities with a clear ninth bit (%i)", async (province, ninth) => {
    const { envelope, entry, certificate } = await enrolledExample(province, { usage: Uint8Array.of(3, 3, 7, 6, ninth) });
    const bytes = encode(envelope);
    const state = mobileTrustData.stateAuthorities.find(row => row.province === province);
    const sha256 = createHash("sha256").update(Buffer.from(certificate, "base64")).digest("hex");
    vi.spyOn(mobileTrustData, "stateAuthorities", "get").mockReturnValue([{ ...state, issuerId: entry.issuer_id, sha256 }]);
    vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([{ ...entry, name: state.issuer }]);
    // Fresh metadata alone cannot grant a replacement root the special encoding exception.
    await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject({ issuerTrusted: false });
    vi.spyOn(stateMdl, "paddedUsagePins", "get").mockReturnValue({ [province]: sha256 });
    await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject(ninth ?
      { issuerTrusted: false } : { issuerTrusted: true, issuerName: state.issuer, issuerSource: { sha256 } });
    await expect(verifyMdoc(bytes, { now, trustAnchors: [{ ...anchor, certificate }] }))
      .resolves.toMatchObject({ issuerTrusted: false });
  }
);

it.each([
  [false, ["1.0.18013.5.1.2"], true],
  [true, ["1.0.18013.5.1.2"], false],
  [false, ["1.0.18013.5.1.6"], false],
  [false, ["1.0.18013.5.1.2", "1.0.18013.5.1.6"], false],
])("limits Illinois root Extended Key Usage by criticality (%s) and purpose (%j)", async (critical, keyPurposes, accepted) => {
  const { envelope, entry, certificate } = await enrolledExample("US-IL", { purpose: { critical, keyPurposes } });
  const bytes = encode(envelope);
  const state = mobileTrustData.stateAuthorities.find(row => row.province === "US-IL");
  const sha256 = createHash("sha256").update(Buffer.from(certificate, "base64")).digest("hex");
  vi.spyOn(mobileTrustData, "stateAuthorities", "get").mockReturnValue([{ ...state, issuerId: entry.issuer_id, sha256 }]);
  vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([{ ...entry, name: state.issuer }]);
  // A matching directory entry cannot authorize a replacement key or extend the exception to local anchors.
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject({ issuerTrusted: false });
  vi.spyOn(stateMdl, "illinoisRootPin", "get").mockReturnValue(sha256);
  await expect(verifyMdoc(bytes, { now })).resolves.toMatchObject(accepted ?
    { issuerTrusted: true, issuerName: state.issuer, issuerSource: { sha256, source: state.source } } :
    { issuerTrusted: false });
  await expect(verifyMdoc(bytes, { now, trustAnchors: [{ ...anchor, certificate }] }))
    .resolves.toMatchObject({ issuerTrusted: false });
});

it("withholds attribution when the authority and a valid chain belong to different states", async () => {
  const { envelope, entry } = await enrolledExample("US-CA");
  vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([entry]);
  await expect(verifyMdoc(encode(envelope), { now })).resolves.toMatchObject({ issuerTrusted: false, issuerName: null });
});

it.each([
  ["document type", { docType: "org.example.birth" }],
  ["namespace", { namespaces: ["org.example.birth"] }],
])("withholds trust when the IACA signs outside its permitted %s", async (_, mismatch) => {
  const trustAnchors = [{ ...anchor, ...mismatch }];
  await expect(verifyMdoc(response, { now, trustAnchors })).resolves.toMatchObject({ issuerTrusted: false });
});

it("withholds attribution if two independently installed entries match the same signing path", async () => {
  const trustAnchors = [anchor, { ...anchor, issuer: "Another Utopia" }];
  await expect(verifyMdoc(response, { now, trustAnchors })).resolves.toMatchObject({
    issuerTrusted: false, issuerName: null,
  });
});

it("requires a valid IACA signature over the document signer certificate", async () => {
  const { auth, envelope } = example();
  const leaf = auth[1].get(33);
  leaf[leaf.length - 1] ^= 1;
  // The original COSE signature still verifies under the unchanged leaf public key.
  await expect(verifyMdoc(encode(envelope), { now, trustAnchors: [anchor] })).resolves.toMatchObject({
    issuerTrusted: false, issuerName: null,
  });
});

it.each([
  ["key agreement in place of digital signature", "03020780", "03020308"],
  ["an unsupported critical extension", "0603551d250101ff", "0603551d790101ff"],
  ["a different extended key usage", "060728818c5d050102", "060728818c5d050106"],
  ["a certificate issued after the signed MSO", "3230313030313030303030305a", "3230313030323030303030305a"],
])("rejects a signer with %s even without installed trust anchors", async (_, originalHex, newHex) => {
  const { auth, envelope } = example();
  const leaf = Buffer.from(auth[1].get(33));
  const original = Buffer.from(originalHex, "hex"), replacement = Buffer.from(newHex, "hex");
  expect(original.length).toBe(replacement.length);
  const offset = leaf.indexOf(original);
  expect(offset).toBeGreaterThan(0);
  expect(leaf.lastIndexOf(original)).toBe(offset);
  leaf.set(replacement, offset);
  auth[1].set(33, leaf);
  await expect(verifyMdoc(encode(envelope), { now })).rejects.toThrow();
});

it("rejects an IACA root supplied in the credential x5chain", async () => {
  const { auth, envelope } = example();
  const headers = auth[1];
  headers.set(33, [headers.get(33), root]);
  await expect(verifyMdoc(encode(envelope), { now, trustAnchors: [anchor] })).rejects.toThrow();
});

it("reads a standalone selectively disclosed IssuerSigned, without filling undisclosed fields from the MSO", async () => {
  const { signed, items } = example();
  items.splice(1);
  const result = await verifyMdoc(encode(signed), { now, trustAnchors: [anchor] });
  expect(result.issuerTrusted).toBe(true);
  expect(result.fields).toEqual([{ namespace, identifier: "family_name", value: "Doe" }]);
});

it.each([
  ["one changed character in a disclosed field", ({ items }) => {
    const item = items[0].value;
    expect(item.at(-1)).toBe("e".charCodeAt(0));
    item[item.length - 1] = "a".charCodeAt(0);
  }],
  ["a repeated disclosed item with an individually valid digest", ({ items }) => items.push(items[0])],
  ["one changed bit in the issuer signature", ({ auth }) => { auth[3][5] ^= 1; }],
  ["a substituted document type", ({ document }) => document.set("docType", docType + "2")],
  ["the signed items placed under a different namespace", ({ signed, items }) => {
    signed.set("nameSpaces", new Map([["other.namespace", items]]));
  }],
  ["a non-success response status", ({ envelope }) => envelope.set("status", 10)],
  ["multiple documents in this single-document profile", ({ envelope, document }) => {
    envelope.get("documents").push(document);
  }],
  ["malformed detached device authentication", ({ document }) => {
    document.get("deviceSigned").get("deviceAuth").set("deviceMac", []);
  }],
  ["embedded device namespaces containing a CBOR array", ({ document }) => {
    document.get("deviceSigned").set("nameSpaces", new Tagged(24, encode([])));
  }],
  ["an algorithm supplied only in the unprotected header", ({ auth }) => {
    auth[0] = new Uint8Array();
    auth[1].set(1, -7);
  }],
])("rejects %s before releasing fields", async (_, change) => {
  const parts = example();
  change(parts);
  await expect(verifyMdoc(encode(parts.envelope), { now, trustAnchors: [anchor] })).rejects.toThrow();
});

it("checks the original tag-24 item bytes, including its CBOR byte-string header", async () => {
  const { items } = example();
  const canonical = Buffer.from(encode(items[0]));
  expect(canonical.subarray(0, 4)).toEqual(Buffer.from([0xd8, 24, 0x58, 99]));
  const offset = response.indexOf(canonical);
  expect(offset).toBeGreaterThan(0);
  // Both byte-string lengths decode to 99. Re-encoding before hashing would hide this change.
  const changed = Buffer.concat([response.subarray(0, offset + 2), Buffer.from([0x59, 0, 99]),
    response.subarray(offset + 4)]);
  await expect(verifyMdoc(changed, { now })).rejects.toThrow();
});

it.each(["2020-10-01T13:30:01Z", "2021-10-01T13:30:03Z"])(
  "withholds fields outside the signed MSO validity period (%s)", async date => {
    await expect(verifyMdoc(response, { now: Date.parse(date) })).rejects.toThrow();
  }
);

it("rejects trailing bytes and duplicate CBOR map keys", async () => {
  await expect(verifyMdoc(Buffer.concat([response, Buffer.of(0)]), { now })).rejects.toThrow();
  expect(response[0]).toBe(0xa3);
  const duplicateStatus = Buffer.concat([Buffer.of(0xa4), response.subarray(1), encode("status"), encode(0)]);
  await expect(verifyMdoc(duplicateStatus, { now })).rejects.toThrow();
});

it("bounds depth, aggregate CBOR tokens and declared lengths before processing claims", () => {
  const leaf = Array(512).fill(null);
  expect(readCbor(encode([leaf, leaf]))).toHaveLength(2);
  expect(() => readCbor(encode(Array(17).fill(leaf)))).toThrow();
  expect(() => readCbor(Buffer.concat([Buffer.alloc(32, 0x81), Buffer.of(0)]))).toThrow();
  expect(() => readCbor(Buffer.of(0x9a, 0xff, 0xff, 0xff, 0xff))).toThrow();
  expect(() => readCbor(encode(new Uint8Array(MAX_MDOC_BYTES)))).toThrow();
});

it("links every packaged signer list to its own issuer, including rotated roots", async () => {
  expect(mobileTrustData.signerLists.length).toBeGreaterThan(0);
  for (const list of mobileTrustData.signerLists) {
    const roots = await stateMdl.publicMdlCandidates({ country: "US", province: list.province, docType, namespaces: [namespace] });
    const authority = roots.find(row => row.issuerId === list.issuerId);
    const crl = CertificateRevocationList.fromBER(Buffer.from(list.der, "base64"));
    const serial = crl.revokedCertificates?.[0]?.userCertificate.valueBlock.valueHexView;
    const check = await signerRevocation(authority, serial ?? Uint8Array.of(1), Date.parse(list.thisUpdate));
    expect(check).toMatchObject({ source: list.source, status: serial ? "revoked" : "unlisted" });
    const expired = await signerRevocation(authority, serial ?? Uint8Array.of(1), Date.parse(list.nextUpdate));
    expect(expired.status).toBe(serial ? "revoked" : "stale");
    expect(await signerRevocation({ ...authority, issuerId: "wrong" }, Uint8Array.of(1), Date.parse(list.thisUpdate)))
      .toBeUndefined();
  }
});

it("checks the exact authority and full serial offline before releasing signed fields", async () => {
  const network = vi.fn(() => { throw Error("Unexpected request"); });
  vi.stubGlobal("fetch", network);
  // The ASN.1 sign byte must not obscure the match. Converting these serials to Number would also lose the last bit.
  const { envelope, auth, entry, certificate } = await enrolledExample("US-AZ", {
    serial: Uint8Array.of(0, 0x80, 0, 0, 0, 0, 0, 0, 1),
  });
  const bytes = encode(envelope);
  vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([entry]);
  const info = {
    issuer: "Fictional IACA", source: "https://test.example/issuer.crl",
    thisUpdate: "2021-01-01T00:00:00Z", nextUpdate: "2021-02-01T00:00:00Z",
  };
  const list = { ...info, issuerId: entry.issuer_id,
    issuerSha256: createHash("sha256").update(Buffer.from(certificate, "base64")).digest("hex"),
    serials: ["8000000000000000"] };
  const source = vi.spyOn(mobileTrustData, "signerLists", "get").mockReturnValue([list]);
  for (const [time, status] of [[now, "unlisted"], [now - 1, "future"], [Date.parse(info.nextUpdate), "stale"]]) {
    const result = await verifyMdoc(bytes, { now: time });
    expect(result.issuerTrusted).toBe(true);
    expect(result.revocation).toEqual({ ...info, status });
  }

  const revoked = { ...list, serials: ["8000000000000001"] };
  const rotated = { ...revoked, issuerSha256: "e".repeat(64) };
  for (const other of [rotated, { ...revoked, issuerId: "x509_aki:other" }]) {
    source.mockReturnValue([other]);
    const result = await verifyMdoc(bytes, { now });
    expect(result.issuerTrusted).toBe(true);
    expect(result.revocation).toBeUndefined();
  }
  source.mockReturnValue([rotated, revoked]);
  const leaf = auth[1].get(33);
  const signer = await checkDocumentSigner([leaf], { docType, namespaces: [namespace], signed: now, now });
  expect(signer).toMatchObject({ trusted: false, issuer: null, revocation: { status: "revoked" } });
  for (const time of [now, now - 1, Date.parse(info.nextUpdate)]) {
    // A stale list or an incorrect device clock cannot clear a known revocation.
    await expect(verifyMdoc(bytes, { now: time })).rejects.toMatchObject({
      revocation: { ...info, status: "revoked" },
    });
  }
  await expect(verifyMdoc(bytes, { now })).rejects.toBeInstanceOf(RevokedSignerError);
  auth[3][0] ^= 1;
  await expect(verifyMdoc(encode(envelope), { now })).rejects.toMatchObject({ code: "signature" });
  expect(network).not.toHaveBeenCalled();
});

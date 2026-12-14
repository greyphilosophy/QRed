import { Buffer } from "node:buffer";
import { encode, Tagged } from "cborg";
import { expect, it } from "vitest";
import { encodeBase64Url } from "../byteCodec.js";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { engagement, options, uri, walletReply } from "../testSupport/nearbyWallet.js";
import { readCbor } from "./cbor.js";
import { createProximitySession, readEngagement } from "./proximity.js";
import { nearbyField } from "./nearbyLicense.js";
import { paperClaims, mdocPaperFields } from "./paperFields.js";
import { agreement } from "./sessionKeys.js";
import { verifyMdoc } from "./verify.js";

const now = Date.parse("2021-01-01T00:00:00Z");
const fields = ["family_name", "issue_date"];
const session = async () => createProximitySession(await readEngagement(uri), fields);
const fixture = name => Buffer.from(readFixture("iso-mdoc", name).toString(), "base64");

it("checks the original ISO 18013-5 Annex D MAC with the published reader key and transcript", async () => {
  const b64 = hex => Buffer.from(hex, "hex").toString("base64url");
  const readerPrivateKey = await crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256",
    x: b64("60e3392385041f51403051f2415531cb56dd3f999c71687013aac6768bc8187e"),
    y: b64("e58deb8fdbe907f7dd5368245551a34796f7d2215c440c339bb0f7b67beccdfa"),
    d: b64("de3b4b9e5f72dd9b58406ae3091434da48a6f9fd010d88fcb0958e2cebec947c"),
  }, agreement, false, ["deriveBits"]);
  const sessionTranscript = readCbor(fixture("annex-d-transcript.b64")).value;
  const response = fixture("annex-d-response.b64");
  expect((await verifyMdoc(response, { now, readerPrivateKey, sessionTranscript })).deviceAuthenticated).toBe(true);
  await expect(verifyMdoc(response, { now, sessionTranscript })).rejects.toMatchObject({ code: "device" });
  await expect(verifyMdoc(response, { now, readerPrivateKey })).rejects.toMatchObject({ code: "device" });
  sessionTranscript[90] ^= 1;
  await expect(verifyMdoc(response, { now, readerPrivateKey, sessionTranscript })).rejects.toMatchObject({ code: "device" });
});

it.each([false, true])("authenticates exactly the selected fields without retention (signature %s)", async signature => {
  const reader = await session();
  const reply = walletReply(reader.message, { signature });
  expect(reply.fields.sort()).toEqual(fields.map(name => [name, false]));
  expect(reply.docType).toBe("org.iso.18013.5.1.mDL");
  const result = await reader.verify(reply.bytes, { now, trustAnchors: [{
    issuer: "Utopia", certificate: fixture("utopia-iaca.b64").toString("base64"), docType: reply.docType,
    namespaces: ["org.iso.18013.5.1"],
  }] });
  expect(result).toMatchObject({ issuerTrusted: true, deviceAuthenticated: true, fields: [{ value: "Doe" }, { value: "2019-10-20" }] });
  await expect(reader.verify(reply.bytes, { now })).rejects.toThrow();
  const next = await session();
  expect(next.message).not.toEqual(reader.message);
  await expect(next.verify(reply.bytes, { now })).rejects.toThrow();
});

const namespace = "org.iso.18013.5.1";

it.each([false, true])("accepts a signed subset and tracks omissions with or without element errors (%s)", async withErrors => {
  const reader = await session();
  const reply = walletReply(reader.message, { disclose: ["family_name"], signature: withErrors,
    alter: doc => { if (withErrors) doc.set("errors", { [namespace]: { issue_date: 0 } }); } });
  const result = await reader.verify(reply.bytes, { now });
  expect(result).toMatchObject({ deviceAuthenticated: true, issuerTrusted: false, notProvided: ["issue_date"] });
  expect(result.fields).toEqual([{ namespace, identifier: "family_name", value: "Doe" }]);
  expect(mdocPaperFields(result.fields).map(f => f.value)).toEqual(["Doe"]);
});

it("requests document evidence without retention, keeping signed images and categories out of OCR", async () => {
  const selection = paperClaims.map(([id]) => id);
  const reader = await createProximitySession(await readEngagement(uri), selection);
  const reply = walletReply(reader.message);
  expect(reply.fields.sort()).toEqual(selection.map(id => [id, false]).sort());
  const result = await reader.verify(reply.bytes, { now });
  expect(result.fields).toHaveLength(6);
  expect(result.notProvided).toHaveLength(selection.length - 6);
  expect(result.notProvided).toContain("resident_address");
  expect(result.fields.find(f => f.identifier === "portrait").image).toBeInstanceOf(Uint8Array);
  expect(result.fields.find(f => f.identifier === "driving_privileges").value).toContain("Category A");
  expect(mdocPaperFields(result.fields).map(f => f.value)).toEqual(["Doe", "2019-10-20", "2024-10-20", "123456789"]);
});

it.each([
  ["an incorrect device signature", { signature: true, alter: doc => {
    doc.get("deviceSigned").get("deviceAuth").deviceSignature[3][2] ^= 1;
  } }, "device"],
  ["an incorrect device MAC", { wrongMac: true }, "device"],
  ["an extra signed disclosure", { disclose: [...fields, "document_number"] }, "disclosure"],
  ["no shared fields", { disclose: [] }, "disclosure"],
  ["an omitted issuer namespace", { alter: doc => doc.get("issuerSigned").delete("nameSpaces") }, "disclosure"],
  ["a contradictory field error", { alter: doc => doc.set("errors", { [namespace]: { family_name: 0 } }) }, "disclosure"],
  ["a malformed error map", { disclose: ["family_name"], alter: doc => doc.set("errors", { [namespace]: { issue_date: "0" } }) }, "disclosure"],
  ["an unsolicited error", { disclose: ["family_name"], alter: doc => doc.set("errors", { [namespace]: { portrait: 0 } }) }, "disclosure"],
  ["a foreign error namespace", { disclose: ["family_name"], alter: doc => doc.set("errors", { other: { issue_date: 0 } }) }, "disclosure"],
  ["a partial reply with a bad proof", { disclose: ["family_name"], wrongMac: true }, "device"],
  ["a changed digest in a partial reply", { disclose: ["family_name"], alter: doc => {
    const item = doc.get("issuerSigned").get("nameSpaces").get(namespace)[0];
    item.value[item.value.length - 1] ^= 1;
  } }, "digest"],
  ["an unrequested substitution", { disclose: ["family_name", "document_number"] }, "disclosure"],
  ["a changed issuer signature", { alter: doc => { doc.get("issuerSigned").get("issuerAuth")[3][0] ^= 1; } }, "signature"],
  ["an altered printed value", { alter: doc => {
    const item = doc.get("issuerSigned").get("nameSpaces").values().next().value[0];
    item.value[item.value.length - 1] ^= 1;
  } }, "digest"],
])("withholds the presentation for %s despite a valid encrypted channel", async (_, change, code) => {
  const reader = await session();
  const reply = walletReply(reader.message, change);
  await expect(reader.verify(reply.bytes, { now })).rejects.toMatchObject({ code });
});

it.each(["ciphertext", "status", "plaintext"])("rejects invalid session data (%s)", async mode => {
  const reader = await session();
  const reply = readCbor(walletReply(reader.message).bytes);
  if (mode === "ciphertext") reply.get("data")[0] ^= 1;
  if (mode === "status") reply.set("status", 10);
  if (mode === "plaintext") reply.set("data", fixture("annex-d-response.b64"));
  await expect(reader.verify(encode(reply), { now })).rejects.toThrow();
});

it.each([[[]], [["age_over_18"]], [["biometric_template_face"]], [["family_name", "family_name"]]])("rejects an invalid field selection %j", async (selection) => {
  await expect(createProximitySession(await readEngagement(uri), selection)).rejects.toThrow();
});

const withOptions = change => new Map(engagement).set(2, [[2, 1, new Map([...options, ...change])]]);
it("selects only the peripheral service from a dual-role wallet and declines central-only wallets", async () => {
  const central = Buffer.from("24e9677218cd476faec51eda49c8ff44", "hex");
  const qr = withOptions([[1, true], [11, central]]);
  const read = () => readEngagement("mdoc:" + encodeBase64Url(encode(qr)));
  expect((await read()).service).toEqual("45efef74-2b2c-4837-a9a3-b0e1d05a6917");
  qr.get(2)[0][2].set(0, false).delete(10);
  await expect(read()).rejects.toMatchObject({ code: "unsupported-ble" });
});

it.each([
  ["a missing central service for a dual-role wallet", withOptions([[1, true]])],
  ["inconsistent BLE roles", withOptions([[0, false], [1, true], [11, options.get(10)]])],
  ["a missing service", withOptions([[10, null]])],
  ["a Bluetooth assigned service", withOptions([[10, Buffer.from("0000180d00001000800000805f9b34fb", "hex")]])],
  ["an unsupported cipher suite", new Map(engagement).set(1, [2, engagement.get(1)[1]])],
  ["an off-curve point", new Map(engagement).set(1, [1, new Tagged(24, encode(
    new Map([[1, 2], [-1, 1], [-2, new Uint8Array(32)], [-3, new Uint8Array(32)]])))])],
])("rejects %s before offering a connection", async (_, qr) => {
  await expect(readEngagement("mdoc:" + encodeBase64Url(encode(qr)))).rejects.toThrow();
});

it.each(["mdoc:!", "mdoc:AA", uri + "=", "mdoc:" + "A".repeat(4096)])("rejects malformed QR input %#", async text => {
  await expect(readEngagement(text)).rejects.toThrow();
});

const licenseField = (identifier, value) => nearbyField(namespace, identifier, value, {
  requested: new Set([identifier]), signer: { country: "US", province: "US-WA" }, validFrom: now,
});

it("preserves printed values and the individual signed privilege details for manual inspection", () => {
  expect(licenseField("sex", 0)).toMatchObject({ value: "0" });
  expect(licenseField("issuing_country", "US")).toMatchObject({ value: "US" });
  expect(licenseField("issuing_jurisdiction", "US-WA")).toMatchObject({ value: "US-WA" });
  expect(licenseField("birth_date", new Tagged(1004, "1980-02-29"))).toMatchObject({ value: "1980-02-29" });
  const date = "2020-10-20T10:00:00Z";
  expect(licenseField("issue_date", new Tagged(0, date))).toMatchObject({ value: date });
  expect(licenseField("signature_usual_mark", Uint8Array.of(1))).toMatchObject({ comparable: false });
  const codes = [new Map([["code", "01"], ["sign", "="], ["value", "A"]])];
  const categories = [new Map([["vehicle_category_code", "B"], ["codes", codes]])];
  expect(licenseField("driving_privileges", categories)).toMatchObject({
    comparable: false, value: "Category B · code 01 sign = value A",
  });
});

it.each([
  ["issuing_country", "CA"], ["issuing_jurisdiction", "US-CA"],
  ["issue_date", new Tagged(1004, "2022-01-01")], ["birth_date", new Tagged(1004, "1981-02-29")],
  ["portrait", "a URL"], ["signature_usual_mark", new Uint8Array()], ["height", -1],
  ["family_name", true], ["family_name", new Map()], ["resident_address", "   "],
  ["driving_privileges", [new Map([["vehicle_category_code", "C"], ["codes", [true]]])]],
])("rejects malformed or inconsistent %s data", (id, data) => {
  expect(() => licenseField(id, data)).toThrow();
});

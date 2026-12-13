import { Buffer } from "node:buffer";
import { encode, Tagged } from "cborg";
import { expect, it } from "vitest";
import { encodeBase64Url } from "../byteCodec.js";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { engagement, options, uri, walletReply } from "../testSupport/nearbyWallet.js";
import { readCbor } from "./cbor.js";
import { createProximitySession, readEngagement } from "./proximity.js";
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

it.each([
  ["an incorrect device signature", { signature: true, alter: doc => {
    doc.get("deviceSigned").get("deviceAuth").deviceSignature[3][2] ^= 1;
  } }, "device"],
  ["an incorrect device MAC", { wrongMac: true }, "device"],
  ["an extra signed disclosure", { disclose: [...fields, "document_number"] }, "disclosure"],
  ["a missing field", { disclose: ["family_name"] }, "disclosure"],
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

it.each([[[]], [["portrait"]], [["family_name", "family_name"]]])("rejects an invalid field selection %j", async (selection) => {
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

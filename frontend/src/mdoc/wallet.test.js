import { Buffer } from "node:buffer";
import { encode, Tagged } from "cborg";
import { CompactEncrypt, importJWK } from "jose";
import { Certificate } from "pkijs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { bytesToHex, decodeBase64Url, encodeBase64Url, sha256, utf8 } from "../byteCodec.js";
import { readCbor } from "./cbor.js";
import * as mobileTrustData from "./mobileTrustData.js";
import { RevokedSignerError } from "./signerRevocation.js";
import { dcApiSessionTranscript, requestMdocAgeProof, supportsMdocWallet } from "./wallet.js";

const origin = "https://example.com";
const namespace = "org.iso.18013.5.1", docType = namespace + ".mDL";
const now = Date.parse("2021-01-01T00:00:00Z");
const empty = new Uint8Array();
const protectedBytes = encode(new Map([[1, -7]]));
const signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };
const tag = value => new Tagged(24, encode(value));
const newSigningPair = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);

let issuer, device, certBytes, deviceCoseKey;
beforeAll(async () => {
  // Reuse the fictional Annex D signer's certificate profile with disposable signing keys.
  const annexD = readCbor(Buffer.from(readFixture("iso-mdoc", "annex-d-response.b64").toString(), "base64"));
  const template = annexD.get("documents")[0].get("issuerSigned").get("issuerAuth")[1].get(33);
  const cert = Certificate.fromBER(template);
  [issuer, device] = await Promise.all([newSigningPair(), newSigningPair()]);
  await cert.subjectPublicKeyInfo.importKey(issuer.publicKey);
  await cert.sign(issuer.privateKey, "SHA-256");
  certBytes = new Uint8Array(cert.toSchema().toBER(false));
  const jwk = await crypto.subtle.exportKey("jwk", device.publicKey);
  deviceCoseKey = new Map([[1, 2], [-1, 1], [-2, decodeBase64Url(jwk.x)], [-3, decodeBase64Url(jwk.y)]]);
});

async function sign(privateKey, payload) {
  const structure = encode(["Signature1", protectedBytes, empty, payload]);
  return new Uint8Array(await crypto.subtle.sign(signingAlgorithm, privateKey, structure));
}

async function makeDeviceResponse(transcript, {
  value = true, identifier = "age_over_18", mac = false, wrongDevice = false, certificate = certBytes,
} = {}) {
  const item = tag({ digestID: 0, elementIdentifier: identifier, elementValue: value, random: new Uint8Array(16) });
  const signed = new Tagged(0, "2020-10-02T00:00:00Z");
  const mso = {
    version: "1.0", docType, deviceKeyInfo: { deviceKey: deviceCoseKey }, digestAlgorithm: "SHA-256",
    valueDigests: { [namespace]: new Map([[0, await sha256(encode(item))]]) },
    validityInfo: { signed, validFrom: signed, validUntil: new Tagged(0, "2021-10-01T00:00:00Z") },
  };
  const payload = encode(tag(mso));
  const issuerSigned = {
    nameSpaces: { [namespace]: [item] },
    issuerAuth: [protectedBytes, new Map([[33, certificate]]), payload, await sign(issuer.privateKey, payload)],
  };
  const nameSpaces = tag(new Map());
  const authBytes = encode(tag(["DeviceAuthentication", readCbor(transcript), docType, nameSpaces]));
  const deviceSignature = [protectedBytes, {}, null, await sign(wrongDevice ? issuer.privateKey : device.privateKey, authBytes)];
  const deviceSigned = { nameSpaces, deviceAuth: mac ? { deviceMac: deviceSignature } : { deviceSignature } };
  return encode({ version: "1.0", status: 0, documents: [{ docType, issuerSigned, deviceSigned }] });
}

function wallet(options = {}) {
  const get = vi.fn(async ({ digital }) => {
    const [{ protocol, data }] = digital.requests;
    const jwk = data.client_metadata.jwks.keys[0];
    const thumbprintKey = options.wrongKey ? await crypto.subtle.exportKey("jwk", device.publicKey) : jwk;
    const transcript = await dcApiSessionTranscript(options.origin ?? origin, options.nonce ?? data.nonce, thumbprintKey);
    const bytes = await makeDeviceResponse(transcript, options);
    const payload = { vp_token: { age: [encodeBase64Url(bytes)] } };
    if (options.plaintext) return { protocol, data: payload };
    const encryptionKey = await importJWK(jwk, "ECDH-ES");
    const jwe = await new CompactEncrypt(utf8.encode(JSON.stringify(payload)))
      .setProtectedHeader({ alg: "ECDH-ES", enc: "A128GCM", kid: jwk.kid }).encrypt(encryptionKey);
    return { protocol, data: { response: jwe } };
  });
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("DigitalCredential", { userAgentAllowsProtocol: p => p === "openid4vp-v1-unsigned" });
  vi.stubGlobal("navigator", { credentials: { get } });
  return get;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("matches the independent OpenID4VP 1.0 B.2.6.2 session transcript", async () => {
  const key = { kty: "EC", crv: "P-256",
    x: "DxiH5Q4Yx3UrukE2lWCErq8N8bqC9CHLLrAwLz5BmE0", y: "XtLM4-3h5o3HUH0MHVJV0kyq0iBlrBwlh8qEDMZ4-Pc" };
  const transcript = await dcApiSessionTranscript(origin, "exc7gBkxjx1rdc9udRrveKvSsJIq80avlXeLHhGwqtA", key);
  expect(bytesToHex(transcript)).toBe("83f6f682764f70656e4944345650444341504948616e646f7665725820fbece366f4212f9762c74cfdbf83b8c69e371d5d68cea09cb4c48ca6daab761a");
});

it.each([true, false])("validates a fresh encrypted minimal disclosure including age result %s", async value => {
  const get = wallet({ value });
  const network = vi.fn(() => { throw Error("Unexpected fetch"); });
  vi.stubGlobal("fetch", network);
  expect(supportsMdocWallet()).toBe(true);
  expect(get).not.toHaveBeenCalled();
  const result = await requestMdocAgeProof({ now });
  expect(result).toMatchObject({
    issuerTrusted: false, deviceAuthenticated: true, fields: [{ namespace, identifier: "age_over_18", typedValue: value }],
  });
  const [{ digital }] = get.mock.calls[0];
  const [{ protocol, data }] = digital.requests;
  expect(protocol).toBe("openid4vp-v1-unsigned");
  expect(data.dcql_query.credentials).toEqual([{ id: "age", meta: { doctype_value: docType }, format: "mso_mdoc",
    claims: [{ path: [namespace, "age_over_18"], intent_to_retain: false }] }]);
  expect(data.client_id).toBeUndefined();
  expect(data.client_metadata.jwks.keys[0]).not.toHaveProperty("d");
  expect(network).not.toHaveBeenCalled();
});

it.each([
  ["wrong nonce", { nonce: "old-request" }],
  ["wrong browser origin", { origin: "https://different.example" }],
  ["different encryption key thumbprint", { wrongKey: true }],
  ["wrong claim", { identifier: "age_over_21" }],
  ["boolean represented as text", { value: "true" }],
  ["proof from another device key", { wrongDevice: true }],
  ["device MAC", { mac: true }],
  ["unencrypted response", { plaintext: true }],
])("rejects %s from the wallet", async (_, options) => {
  wallet(options);
  await expect(requestMdocAgeProof({ now })).rejects.toThrow();
});

it("generates a new encryption key and challenge on each request and rejects a replayed reply", async () => {
  const get = wallet();
  await requestMdocAgeProof({ now });
  get.mockResolvedValueOnce(await get.mock.results[0].value);
  await expect(requestMdocAgeProof({ now })).rejects.toThrow();
  const [first, second] = get.mock.calls.map(([{ digital }]) => digital.requests[0].data);
  expect(first.nonce).not.toBe(second.nonce);
  expect(first.client_metadata.jwks.keys[0].x).not.toBe(second.client_metadata.jwks.keys[0].x);
});

it("does not invoke the wallet for an aborted request or unsupported protocol", async () => {
  const get = wallet();
  await expect(requestMdocAgeProof({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  vi.stubGlobal("DigitalCredential", { userAgentAllowsProtocol: () => false });
  await expect(requestMdocAgeProof()).rejects.toThrow(/unavailable/);
  expect(get).not.toHaveBeenCalled();
});

it("withholds the age claim for a revoked signer and checks device proof before disclosing the reason", async () => {
  const network = vi.fn(() => { throw Error("Unexpected request"); });
  vi.stubGlobal("fetch", network);
  const keys = await newSigningPair();
  const root = Certificate.fromBER(Buffer.from(readFixture("iso-mdoc", "utopia-iaca.b64").toString(), "base64"));
  await root.subjectPublicKeyInfo.importKey(keys.publicKey);
  await root.sign(keys.privateKey, "SHA-256");
  const der = new Uint8Array(root.toSchema().toBER());
  const anchor = { issuer: "Fictional Utopia", certificate: encodeBase64Url(der), docType, namespaces: [namespace] };
  const leaf = Certificate.fromBER(certBytes);
  await leaf.sign(keys.privateKey, "SHA-256");
  const certificate = new Uint8Array(leaf.toSchema().toBER());
  const list = {
    issuer: anchor.issuer, issuerSha256: bytesToHex(await sha256(der)), source: "https://example.test/utopia.crl",
    thisUpdate: "2020-12-01T00:00:00Z", nextUpdate: "2021-02-01T00:00:00Z", serials: [],
  };
  const lists = vi.spyOn(mobileTrustData, "signerLists", "get").mockReturnValue([list]);
  const request = () => requestMdocAgeProof({ now, trustAnchors: [anchor] });
  wallet({ certificate });
  await expect(request()).resolves.toMatchObject({
    issuerTrusted: true, deviceAuthenticated: true, revocation: { status: "unlisted" },
  });
  lists.mockReturnValue([{ ...list, serials: [bytesToHex(leaf.serialNumber.valueBlock.valueHexView)] }]);
  await expect(request()).rejects.toBeInstanceOf(RevokedSignerError);
  wallet({ certificate, wrongDevice: true });
  await expect(request()).rejects.toMatchObject({ code: "device" });
  expect(network).not.toHaveBeenCalled();
});

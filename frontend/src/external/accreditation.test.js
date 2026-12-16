import { Buffer } from "node:buffer";
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accreditationPlan, findAccreditations, readAccreditation } from "./accreditation.js";
import { forgetAccreditation, savedIssuerKeys, saveAccreditation } from "./savedAccreditations.js";
import { planLookup } from "./providers.js";

const authority = "did:cheqd:mainnet:e1fe20a2-2cb2-421e-a700-9f1a78bf00f2";
const did = "did:cheqd:mainnet:194f52e8-5e1b-49f0-b396-3b0bddbd5304";
const address = authority + "/resources/71cc8d61-d769-44ca-a492-4128648b5058";
const named = authority + "?resourceName=Registrar&resourceType=VerifiableAccreditationToAttest";
const resolver = "https://resolver.cheqd.net/1.0/identifiers/";
const pair = generateKeyPairSync("ed25519"), kid = authority + "#key";
const seconds = Math.floor(Date.now() / 1000);
const scope = { schemaId: "https://example.org/schema", types: ["BirthCertificate"], limitJurisdiction: "US-WA" };
const subject = { id: did, name: "Example Records Office", accreditedFor: [scope] };
const vc = { type: ["VerifiableCredential", "VerifiableAccreditationToAttest"], credentialSubject: subject };
const claims = { iss: authority, sub: did, nbf: seconds - 600, exp: seconds + 600, vc };
const encode = input => Buffer.from(JSON.stringify(input)).toString("base64url");

function token(payload = {}, header = {}, signer = pair) {
  const data = encode({ alg: "EdDSA", kid, ...header }) + "." + encode({ ...claims, ...payload });
  return data + "." + sign(null, Buffer.from(data), signer.privateKey).toString("base64url");
}

function document(signer = pair) {
  return { id: authority, authentication: [kid], verificationMethod: [{
    id: kid, type: "JsonWebKey2020", controller: authority, publicKeyJwk: signer.publicKey.export({ format: "jwk" }),
  }] };
}

function resolve(jwt, doc = document(), target = address) {
  fetch.mockResolvedValueOnce(Response.json({ didDocument: doc })).mockResolvedValueOnce(new Response(jwt));
  return readAccreditation(target);
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

it("restricts resource lookups to mainnet and explicit resource types, before any request", async () => {
  for (const input of [did, "https://example.org/" + address, address.replace("mainnet", "testnet"),
    address + "#key", address + "?next=foo", named + "&x", named.replace("Registrar", "../name"),
    named.replace("ToAttest", "ToAccredit"), address.replace(authority, "did:web:example.org")]) {
    expect(accreditationPlan(input)).toBeNull();
    await expect(readAccreditation(input)).rejects.toThrow();
  }
  await expect(readAccreditation(address, AbortSignal.abort())).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("verifies only the signed claims and sends no data to the subject or schema", async () => {
  const jwt = token();
  const body = JSON.stringify({ credentialSubject: { name: "Unsigned wrapper" }, proof: { type: "JwtProof2020", jwt } });
  const grant = await resolve(body, document(), named);
  expect(grant).toMatchObject({ did, id: kid, authority, name: subject.name, scopes: [scope], jwt });
  expect(grant.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([resolver + authority, resolver + named]);
  for (const [, options] of fetch.mock.calls) expect(options).toMatchObject({
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
  });
});

it("rejects mismatched, revoked, unapproved and ambiguous authentication methods", async () => {
  const doc = document(), key = doc.verificationMethod[0];
  for (const changed of [{ id: did }, { deactivated: true }, { authentication: [], assertionMethod: [kid] },
    { verificationMethod: [{ ...key, controller: did }] }, { verificationMethod: [{ ...key, revoked: true }] },
    { authentication: [kid, { ...key, id: "#other" }] }]) {
    fetch.mockReset();
    await expect(resolve(token({}, { kid: undefined }), { ...doc, ...changed })).rejects.toThrow();
  }
});

it("rejects forged, oversized, conflicting, self-issued and inactive records", async () => {
  const jwt = token();
  for (const invalid of [jwt.replace(encode(claims), encode({ ...claims, exp: seconds + 900 })),
    token({}, { alg: "none" }), token({}, { kid: did + "#key" }), token({}, { crit: ["x"] }),
    token({ iss: did }), token({ sub: authority, vc: { ...vc, credentialSubject: { ...subject, id: authority } } }),
    token({ sub: authority }), token({ exp: seconds }), token({ nbf: seconds + 500 }),
    token({ iat: seconds + 500 }), token({ aud: "another-verifier" }),
    token({ vc: { ...vc, type: ["VerifiableCredential"] } }), token({ vc: { ...vc, issuer: did } }),
    token({ vc: { ...vc, credentialSubject: { ...subject, accreditedFor: [] } } }),
    token({ vc: { ...vc, credentialSubject: { ...subject, accreditedFor: [{ ...scope, types: ["A\u202eB"] }] } } }),
    '{"jwt":"' + jwt + '","jwt":"' + jwt + '"}', "x".repeat(131073)]) {
    await expect(resolve(invalid)).rejects.toThrow();
  }
});

it("pins the accreditor, rejects rollback or a concurrent overwrite and discards conflicts offline", async () => {
  const cache = new Map();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: k => cache.get(k) ?? null, setItem: (k, v) => cache.set(k, v), removeItem: k => cache.delete(k) });
  const grant = await resolve(token());
  const other = generateKeyPairSync("ed25519");
  const key = { id: did + "#one", algorithm: "Ed25519", publicKey: other.publicKey.export({ format: "jwk" }).x };
  const save = (raw, value, keys = [key], signal = new AbortController().signal) =>
    saveAccreditation(raw, value, "Example Office", keys, signal);
  await expect(save(null, grant, [], AbortSignal.abort())).rejects.toThrow();
  await expect(save(null, grant, [key], AbortSignal.abort())).rejects.toThrow();
  expect(cache.size).toBe(0);
  await save(null, grant);
  const [raw] = cache.values();
  await expect(save(null, grant)).rejects.toThrow();
  await expect(save(raw, await resolve(token({}, {}, other), document(other)))).rejects.toThrow();
  await expect(save(raw, await resolve(token({ nbf: seconds - 900 })))).rejects.toThrow();
  await expect(save(raw, grant, [{ ...key, id: kid }])).rejects.toThrow();
  expect([...cache.values()]).toEqual([raw]);
  const copies = [{ did, keys: [key] }];
  expect(savedIssuerKeys(copies, planLookup(key.id))).toEqual([key]);
  expect(savedIssuerKeys(copies, planLookup(did + "#two"))).toEqual([]);
  copies.push({ did, keys: [{ ...key, publicKey: grant.publicKey }] });
  expect(savedIssuerKeys(copies, planLookup(key.id))).toEqual([]);
  forgetAccreditation(raw, address);
  expect(cache.size).toBe(0);
});

it("lists only the accreditor’s own direct grants and never automatically follows a discovery result", async () => {
  const current = { resourceURI: address, resourceName: "Example", resourceType: "VerifiableAccreditationToAttest" };
  const linkedResourceMetadata = [current, { ...current, nextVersionId: null },
    { ...current, resourceURI: address.replace(authority, did) }, { ...current, resourceURI: "https://example.org/" },
    { ...current, resourceURI: address.slice(0, -1) + "9", nextVersionId: "new" },
    { ...current, resourceURI: address.slice(0, -1) + "8", resourceType: "VerifiableAccreditationToAccredit" }];
  const body = { didDocument: document(), didDocumentMetadata: { linkedResourceMetadata } };
  fetch.mockResolvedValueOnce(Response.json(body));
  await expect(findAccreditations(authority)).resolves.toEqual([{ address, name: "Example" }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(resolver + authority, expect.anything());
  fetch.mockResolvedValueOnce(Response.json({ ...body, didDocumentMetadata: { ...body.didDocumentMetadata, deactivated: true } }));
  await expect(findAccreditations(authority)).rejects.toThrow();
});

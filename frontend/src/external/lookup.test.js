import { generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { encode as toBase58 } from "base58-universal";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { generateSigningKeyPair } from "../signingKeys.js";
import { lookupKeys, planLookup } from "./lookup.js";
import { planNativeLookup } from "./providers.js";
import { sshPublicKey } from "./sshKeys.js";

const web = "did:web:records.example";
const cheqd = "did:cheqd:mainnet:194f52e8-5e1b-49f0-b396-3b0bddbd5304";
const ed = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
const edBytes = Buffer.from(ed.x, "base64url");
const multibase = "z" + toBase58(Uint8Array.of(0xed, 1, ...edBytes));
const key = (did, id = "#one") => ({ id, controller: did, type: "Ed25519VerificationKey2020", publicKeyMultibase: multibase });
const record = did => ({ id: did, verificationMethod: [key(did)], assertionMethod: [did + "#one"] });
const found = did => ({ id: did + "#one", algorithm: "Ed25519", publicKey: ed.x });
function lookup(id, body) {
  fetch.mockResolvedValueOnce(Response.json(body));
  return lookupKeys(planLookup(id));
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("plans without network traffic and only sends the reviewed issuer address, never the fragment or document data", async () => {
  const path = web + ":vital:Records";
  const plan = planLookup(path + "#one");
  expect(plan).toEqual({
    provider: "did:web", did: path, keyId: path + "#one", host: "records.example",
    url: "https://records.example/vital/Records/did.json",
  });
  expect(planLookup(web)).toMatchObject({ keyId: "", url: "https://records.example/.well-known/did.json" });
  expect(planLookup("did:cheqd:mainnet:" + toBase58(crypto.getRandomValues(new Uint8Array(16))))).toMatchObject({ provider: "cheqd" });
  expect(planLookup(cheqd)).toMatchObject({ host: "resolver.cheqd.net", url: "https://resolver.cheqd.net/1.0/identifiers/" + cheqd });
  for (const field of Object.keys(plan)) {
    await expect(lookupKeys({ ...plan, [field]: "https://other.example" })).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();

  const doc = { ...record(path), "@context": "https://ignored.example/context", service: [{ serviceEndpoint: "https://ignored.example" }] };
  fetch.mockResolvedValueOnce(Response.json(doc));
  await expect(lookupKeys({ ...plan, text: "fictional" })).resolves.toEqual([found(path)]);
  await expect(lookup(cheqd + "#one", { didDocument: record(cheqd), didDocumentMetadata: { deactivated: false } }))
    .resolves.toEqual([found(cheqd)]);
  expect(fetch).toHaveBeenCalledTimes(2);
  const options = { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    redirect: "error", signal: expect.any(AbortSignal) };
  expect(fetch).toHaveBeenNthCalledWith(1, plan.url, options);
  expect(fetch).toHaveBeenNthCalledWith(2, "https://resolver.cheqd.net/1.0/identifiers/" + cheqd, options);
});

it("rejects arbitrary URLs, local names, path escapes and ambiguous or unsupported DIDs before fetching", async () => {
  const rejected = [
    undefined, 1, "", "https://records.example", "did:web:localhost", "did:web:printer.local", "did:web:a.internal",
    "did:web:127.0.0.1", "did:web:0x7f000001", "did:web:[::1]", "did:web:foo@records.example", "did:web:xn--doc.example",
    web + "%3A443", web + "/a", web + ":..", web + ":.", web + "::foo", web + ":%2f", web + "?url=a", web + "\n",
    web + ":a".repeat(9), web + (":" + "x".repeat(60)).repeat(4), web + "#", web + "#one#two",
    "did:cheqd:testnet:" + cheqd.split(":").at(-1), "did:cheqd:mainnet:1234", cheqd + "/key", cheqd + "?thing",
    "did:cheqd:mainnet:zzzzzzzzzzzzzzzzzzzzzz", "did:example:records.example",
  ];
  for (const input of rejected) expect(planLookup(input), String(input)).toBeNull();
  await expect(lookupKeys(null)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("reads embedded, relative and referenced methods and normalizes keys for existing native and VC verifiers", async () => {
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  const p256 = "z" + toBase58(Uint8Array.of(0x80, 0x24, 2 + (Buffer.from(ec.y, "base64url")[31] & 1),
    ...Buffer.from(ec.x, "base64url")));
  const { publicKey } = await generateSigningKeyPair("ML-DSA-65");
  const method = (id, type, material) => ({ id, type, controller: web, ...material });
  const doc = {
    id: web, verificationMethod: [key(web), method(web + "#ec", "Multikey", { publicKeyMultibase: p256 })],
    assertionMethod: [
      "#one", "#ec", method("#jwk", "JsonWebKey2020", { publicKeyJwk: ec }),
      method("#ed", "JsonWebKey", { publicKeyJwk: { ...ed, alg: "EdDSA", use: "sig", key_ops: ["verify"] } }),
      method("#old", "Ed25519VerificationKey2018", { publicKeyBase58: toBase58(edBytes) }),
      method("#pq", "JsonWebKey", { publicKeyJwk: { kty: "AKP", alg: "ML-DSA-65", pub: publicKey.split(":")[1] } }),
    ],
  };
  const results = [
    found(web), { id: web + "#ec", algorithm: "P-256", publicKey: p256 },
    { id: web + "#jwk", algorithm: "P-256", publicKey: p256 },
    { ...found(web), id: web + "#ed" }, { ...found(web), id: web + "#old" },
    { id: web + "#pq", algorithm: "ML-DSA-65", publicKey },
  ];
  await expect(lookup(web, doc)).resolves.toEqual(results);
  await expect(lookup(web + "#ec", doc)).resolves.toEqual([results[1]]);
  await expect(lookup(web + "#missing", doc)).resolves.toEqual([]);
});

it("requires the declared ML-DSA parameter set and canonical public JWK bytes", async () => {
  const jwk = generateKeyPairSync("ml-dsa-44").publicKey.export({ format: "jwk" });
  const resolve = publicKeyJwk => lookup(web + "#pq", {
    id: web, assertionMethod: [{ id: "#pq", type: "JsonWebKey", controller: web, publicKeyJwk }],
  });
  await expect(resolve(jwk)).resolves.toEqual([
    { id: web + "#pq", algorithm: "ML-DSA-44", publicKey: "QRed-ML-DSA-44-public:" + jwk.pub },
  ]);
  for (const change of [
    { alg: "ML-DSA-65" }, { pub: [jwk.pub] }, { pub: jwk.pub + "\n" },
    { pub: jwk.pub.slice(0, -1) + "B" }, { priv: "secret" },
  ]) await expect(resolve({ ...jwk, ...change })).rejects.toThrow();
  for (const change of [{ alg: undefined }, { alg: "ML-DSA-87" }, { kty: "OKP" }]) {
    await expect(resolve({ ...jwk, ...change })).resolves.toEqual([]);
  }
});

// An authentication key may enable sign-in without permission to issue signed assertions.
it("requires an active assertion key belonging to the exact DID", async () => {
  const doc = record(web);
  await expect(lookup(web, { ...doc, assertionMethod: undefined, authentication: ["#one"] })).resolves.toEqual([]);
  for (const change of [
    { controller: cheqd }, { revoked: "2020-01-01T00:00:00Z" }, { expires: "2020-01-01T00:00:00Z" },
    { validUntil: "bad" }, { validFrom: "2999-01-01T00:00:00Z" }, { type: "X25519KeyAgreementKey2020" },
    { publicKeyMultibase: "not a key" },
  ]) {
    await expect(lookup(web, { ...doc, verificationMethod: [{ ...key(web), ...change }] })).resolves.toEqual([]);
  }
  for (const change of [{ use: "enc" }, { key_ops: ["sign"] }]) {
    const method = { id: "#one", controller: web, type: "JsonWebKey", publicKeyJwk: { ...ed, ...change } };
    await expect(lookup(web, { id: web, assertionMethod: [method] })).resolves.toEqual([]);
  }
});

it("rejects wrong, deactivated, ambiguous, oversized and malformed documents", async () => {
  const doc = record(web);
  for (const change of [
    { id: cheqd }, { deactivated: true }, { assertionMethod: "#one" }, { assertionMethod: [cheqd + "#one"] },
    { assertionMethod: [key(web)] }, { assertionMethod: ["#one", web + "#one"] },
    { verificationMethod: [key(web), key(web, web + "#one")] },
    { verificationMethod: [{ ...key(web), publicKeyJwk: ed }] },
    { verificationMethod: Array.from({ length: 65 }, (_, i) => key(web, "#" + i)) },
  ]) await expect(lookup(web, { ...doc, ...change })).rejects.toThrow();
  for (const change of [
    { didDocumentMetadata: { deactivated: true } }, { didResolutionMetadata: { error: "notFound" } }, { didDocument: doc },
  ]) await expect(lookup(cheqd, { didDocument: record(cheqd), ...change })).rejects.toThrow();

  // A duplicate JSON field can shadow an earlier ID even when spelled with escapes.
  const duplicate = JSON.stringify(doc).replace("{", '{"i\\u0064":"did:web:other.example",');
  const redirected = Response.json(doc);
  Object.defineProperty(redirected, "redirected", { value: true });
  for (const response of [
    redirected, Response.json(doc, { status: 404 }), new Response(duplicate), new Response(Uint8Array.of(255)),
    Response.json(doc, { headers: { "Content-Length": "131073" } }), Response.json({ ...doc, text: " ".repeat(131072) }),
  ]) {
    fetch.mockResolvedValueOnce(response);
    await expect(lookupKeys(planLookup(web))).rejects.toThrow("Could not read the issuer's public keys.");
  }
});

// The normal signature path accepts input from trusted files. Remote documents require strict point validation.
it("fails closed for low-order Ed25519, invalid P-256, private and conflicting JWK material", async () => {
  for (const publicKeyJwk of [
    { ...ed, x: "A".repeat(43) }, { ...ed, d: ed.x }, { ...ed, alg: "ES256" },
    { kty: "EC", crv: "P-256", x: "A".repeat(43), y: "A".repeat(43) },
    { kty: "AKP", alg: "ML-DSA-65", pub: "a" },
  ]) {
    const method = { id: "#one", controller: web, type: "JsonWebKey", publicKeyJwk };
    await expect(lookup(web, { id: web, assertionMethod: [method] })).rejects.toThrow();
  }
});

it("aborts on timeout or cancellation and ignores a late response after the user leaves", async () => {
  vi.useFakeTimers();
  const plan = planLookup(web);
  fetch.mockImplementationOnce((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(Error("private response details")));
  }));
  const pending = expect(lookupKeys(plan)).rejects.toThrow("Could not read the issuer's public keys.");
  await vi.advanceTimersByTimeAsync(10000);
  await pending;

  const controller = new AbortController();
  fetch.mockResolvedValueOnce(Response.json(record(web)));
  const lookup = lookupKeys(plan, { signal: controller.signal });
  controller.abort();
  await expect(lookup).rejects.toThrow();
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  await expect(lookupKeys(plan, { signal: controller.signal })).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps native usernames distinct from DIDs, URL parameters and numeric GitLab account IDs", () => {
  for (const name of ["github:1", "github:" + "a".repeat(39), "gitlab:x1", "gitlab:a.B_c-2", "gitlab:" + "x".repeat(249)]) {
    expect(planNativeLookup(name, "Ed25519")?.accountId).toBe(name);
    expect(planNativeLookup(name, "ML-DSA-65")).toBeNull();
    expect(planNativeLookup(name, "ML-DSA-44")).toBeNull();
    expect(planLookup(name)).toBeNull();
  }
  for (const input of ["github:" + "a".repeat(40), "github:one.two", "github:one_two", "github:a--b", "github:@user",
    "gitlab:x", "gitlab:123", "gitlab:" + "b".repeat(250), "gitlab:a..b", "gitlab:x.git", "gitlab:x.ATOM",
    "github:user#key", "github:u:two", "GitHub:user", "gitlab:@user", "gitlab:-user", "gitlab:user.",
    "gitlab:x.json/keys", "github:x%2Fy", "github:x?per_page=1", "gitlab:üser", "gitlab:a\nb", "github:foo\n"]) {
    expect(planNativeLookup(input), input).toBeNull();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["github:Example-1", "GitHub", "https://api.github.com/users/Example-1/ssh_signing_keys?per_page=100"],
  ["gitlab:Example_2", "GitLab", "https://gitlab.com/api/v4/users/Example_2/keys?per_page=100"],
])("fetches %s only from the approved signing-key endpoint and refuses incomplete lists", async (accountId, provider, url) => {
  const plan = planNativeLookup(accountId);
  expect(plan).toEqual({ accountId, provider, username: accountId.split(":")[1], host: new URL(url).host, url });
  for (const field of Object.keys(plan)) {
    await expect(lookupKeys({ ...plan, [field]: "github:Alternate" })).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
  const entries = [{ id: 123, key: sshPublicKey(ed.x), ...(provider === "GitLab" && { usage_type: "signing" }) }];
  fetch.mockResolvedValueOnce(Response.json(entries));
  expect(await lookupKeys(plan)).toEqual([{ id: accountId + "#123", algorithm: "Ed25519", publicKey: ed.x }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, {
    mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    redirect: "error", signal: expect.any(AbortSignal),
  });
  // An additional page could contain a conflicting key. Do not follow a provider-supplied link.
  for (const headers of [{ Link: '<https://other.example/page2>; rel="next"' }, { "X-Next-Page": "2" }]) {
    fetch.mockResolvedValueOnce(Response.json(entries, { headers }));
    await expect(lookupKeys(plan)).rejects.toThrow();
  }
  // CORS can hide pagination headers even when there is a next page.
  const page = [...entries, ...Array.from({ length: 99 }, (_, i) => ({
    ...entries[0], id: i + 1, key: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQAB",
  }))];
  fetch.mockResolvedValueOnce(Response.json(page.slice(0, 99)));
  expect(await lookupKeys(plan)).toHaveLength(1);
  fetch.mockResolvedValueOnce(Response.json(page));
  await expect(lookupKeys(plan)).rejects.toThrow();
  fetch.mockResolvedValueOnce(new Response(JSON.stringify(entries).replace('"id":123', '"id":42,"id":123')));
  await expect(lookupKeys(plan)).rejects.toThrow();
  expect(fetch.mock.calls.map(([address]) => address)).toEqual(Array(6).fill(url));
});

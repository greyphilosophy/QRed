import { afterEach, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { unpaddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { credentialPlan } from "../vc/issuerKey.js";
import { credentialKeyReference, sealKeyReference } from "./keyReference.js";
import { planForKey, selectPublishedKey } from "./keyResolution.js";
import { lookupTarget, matchingKey } from "./nativeKey.js";
import { planLookup } from "./providers.js";

const issuer = "did:web:records.example:office";
const method = issuer + "#signing";
const nativeKey = { id: method, algorithm: "Ed25519", publicKey: unpaddedDemoKeys.publicKey };
const credential = { issuer, keyId: method, proofValid: null };

async function seal(issuerDid) {
  const { seals } = await createQRedSeals({ ...unpaddedDemoKeys, issuerDid, content: "Fictional private text" });
  return verifyQRedSeals(seals, "");
}

afterEach(() => vi.unstubAllGlobals());

it("maps both formats to the same public request without carrying document data into the plan", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const page = await seal(method);
  const native = lookupTarget([page]);
  expect(native.reference).toEqual({
    format: "qred", issuer, verificationMethod: method, algorithm: "Ed25519", fingerprint: page.key_id,
  });
  expect(credentialKeyReference(credential)).toEqual({
    format: "w3c", issuer, verificationMethod: method, algorithm: "P-256", fingerprint: null,
  });
  expect(native.plan).toEqual(credentialPlan(credential, null));
  expect(native.plan).toEqual({
    did: issuer, keyId: method, provider: "did:web", host: "records.example",
    url: "https://records.example/office/did.json",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("binds a match to the displayed source, exact method and format algorithm", async () => {
  const { reference, plan } = lookupTarget([await seal(method)]);
  const keys = [nativeKey];
  expect(await selectPublishedKey(reference, keys, plan)).toEqual({
    publicKey: nativeKey.publicKey, source: { id: method, provider: plan.provider, host: plan.host },
  });
  for (const other of [planLookup(issuer), planLookup(issuer + "#other"), { ...plan, host: "other.example" }]) {
    expect(await selectPublishedKey(reference, keys, other)).toBeUndefined();
  }
  expect(await selectPublishedKey(credentialKeyReference(credential), keys, plan)).toBeUndefined();
  for (const change of [{ algorithm: "P-256" }, { id: issuer + "#other" }, { id: "did:web:other.example#signing" }]) {
    expect(await selectPublishedKey(reference, [{ ...nativeKey, ...change }], plan)).toBeUndefined();
  }
});

it("keeps a bare DID distinct from a named method and a manual address", async () => {
  const bare = lookupTarget([await seal(issuer)]);
  expect(bare.reference).toMatchObject({ issuer, verificationMethod: null });
  expect(bare.plan).toEqual(planLookup(issuer));
  expect(await matchingKey(bare, [nativeKey], bare.plan)).toMatchObject({ source: { id: method }, scope: bare.scope });
  const duplicate = { ...nativeKey, id: issuer + "#alias" };
  expect(await matchingKey(bare, [nativeKey, duplicate], bare.plan)).toBeUndefined();
  const legacy = lookupTarget([await seal()]);
  expect(legacy.reference).toMatchObject({ issuer: null, verificationMethod: null });
  expect(legacy.plan).toBeNull();
  expect(await matchingKey(legacy, [nativeKey], planLookup(method))).toMatchObject({ source: { id: method } });
  expect(legacy.reference.issuer).toBeNull();
});

it("keeps embedded key fingerprints separate from issuer addresses and signed-list authority", () => {
  const publicKeyMultibase = "zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR";
  const keyId = "did:key:" + publicKeyMultibase;
  const embedded = { issuer: "https://records.example/office", keyId, publicKeyMultibase, proofValid: true };
  const reference = credentialKeyReference(embedded);
  expect(reference).toMatchObject({
    issuer: embedded.issuer, verificationMethod: keyId, fingerprint: publicKeyMultibase,
  });
  expect(credentialPlan(embedded, null)).toEqual(planLookup(issuer));
  // An embedded key is eligible for issuer confirmation only after local proof verification.
  for (const proofValid of [false, null]) {
    expect(credentialPlan({ ...embedded, proofValid }, null)).toBeNull();
    expect(credentialPlan({ keyId, issuer: embedded.issuer, proofValid }, null)).toBeNull();
  }
  expect(credentialPlan(embedded, { issuers: [{ id: issuer, keys: [] }] })).toBeNull();
  const license = { issuer: keyId, keyId: keyId + "#" + publicKeyMultibase };
  expect(credentialKeyReference(license).fingerprint).toBe(publicKeyMultibase);
  expect(planForKey(credentialKeyReference(license), null, method)).toBeNull();
});

it("keeps account pins, incomplete checks, mixed collections and unsupported signed issuers offline", async () => {
  const page = await seal(method);
  for (const change of [{ version: "4" }, { status: "INVALID" }, { status: "INCOMPLETE" },
    { status: "VALID" }, { issuer_did: "did:future:records" }]) {
    expect(lookupTarget([{ ...page, ...change }])).toBeNull();
  }
  expect(lookupTarget([page, { ...page, issuer_did: issuer + "#other" }])).toBeNull();
  expect(sealKeyReference({ ...page, version: "4" })).toBeNull();
});

it.each(["github:Example-Signer", "gitlab:Example.signer_2"])("binds %s to the signed account and document", async accountId => {
  const page = await seal(accountId);
  const target = lookupTarget([page]);
  const { plan } = target;
  expect(plan.accountId).toBe(accountId);
  expect(planLookup(accountId)).toBeNull();
  const key = { ...nativeKey, id: accountId + "#12" };
  expect(await matchingKey(target, [key], plan)).toMatchObject({
    publicKey: key.publicKey, scope: target.scope, source: { account: plan.username, id: key.id },
  });
  for (const other of ["github:Other", "gitlab:Other", issuer]) {
    const different = lookupTarget([await seal(other)]);
    // Knowing the right public key must not let a response change the account that was printed.
    const alternate = { ...key, id: other + "#12" };
    expect(await matchingKey(target, [alternate], different.plan)).toBeUndefined();
    expect(await matchingKey(target, [alternate], plan)).toBeUndefined();
    expect(lookupTarget([page, { ...page, issuer_did: other }])).toBeNull();
  }
  expect(await matchingKey(target, [key, { ...key, id: accountId + "#34" }], plan)).toBeUndefined();
  expect(await matchingKey(target, [{ ...key, algorithm: "P-256" }], plan)).toBeUndefined();
  const unlocated = lookupTarget([await seal()]);
  expect(await matchingKey(unlocated, [key], plan)).toMatchObject({ source: { account: plan.username } });
  for (const version of ["6", "7"]) {
    const mlDsa = { ...page, version };
    expect(lookupTarget([mlDsa])).toBeNull();
    expect(planForKey(sealKeyReference({ ...mlDsa, issuer_did: undefined }), null, accountId)).toBeNull();
  }
  expect(credentialPlan({ issuer: accountId, keyId: key.id, proofValid: null }, null)).toBeNull();
});

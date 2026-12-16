import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { deflateRawSync, deflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { assembleChunks, MAX_HEALTH_CARD_FILE_BYTES, parseChunk, verifyHealthCardFile, verifySmartHealthCard } from "./verify.js";

const time = "2026-09-01T00:00:00Z";
const now = Date.parse(time);
const nbf = now / 1000 - 3600;
const iss = "https://issuer.example/clinic";
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y } = publicKey.export({ format: "jwk" });
const point = { crv: "P-256", kty: "EC", x, y };
const kid = createHash("sha256").update(JSON.stringify(point)).digest("base64url");
const jwk = { ...point, kid, use: "sig", alg: "ES256" };
const row = { issuer: { iss, name: "Fictional Clinic" }, lastRetrieved: time, keys: [jwk] };
const directory = (...issuerInfo) => ({ now, snapshot: { time, issuerInfo } });
const options = directory(row);
const patient = { fullUrl: "resource:0", resource: { resourceType: "Patient", name: [{ given: ["June"], family: "Sample" }], birthDate: "1980-03-05" } };
const shot = { fullUrl: "resource:1", resource: { resourceType: "Immunization", status: "completed",
  vaccineCode: { coding: [{ code: "207", system: "http://hl7.org/fhir/sid/cvx" }] }, occurrenceDateTime: "2021-05-05",
  patient: { reference: "resource:0" } } };
const bundle = { type: "collection", resourceType: "Bundle", entry: [patient, shot] };
const subject = { fhirVersion: "4.0.1", fhirBundle: bundle };
const vc = { type: ["https://smarthealth.cards#health-card", "https://example.org/other"], credentialSubject: subject };

function signed({ header = { alg: "ES256", zip: "DEF", kid }, claims = {}, payload, bytes } = {}) {
  const encoded = value => Buffer.from(value).toString("base64url");
  const compressed = bytes ?? deflateRawSync(payload ?? JSON.stringify({ iss, nbf, vc, ...claims }));
  const message = encoded(JSON.stringify(header)) + "." + encoded(compressed);
  return message + "." + sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
}

const digits = text => [...text].map(c => String(c.charCodeAt(0) - 45).padStart(2, "0")).join("");
const qr = jws => "shc:/" + digits(jws);
const file = (...jwss) => Buffer.from(JSON.stringify({ verifiableCredential: jwss }));
const proof = signed();
const first = "shc:/1/2/" + digits(proof.slice(0, 100));
const second = "shc:/2/2/" + digits(proof.slice(100));

afterEach(() => vi.unstubAllGlobals());

it("checks a signed single QR, unordered chunks and a single-JWS file offline, exposing only selected fields", async () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const result = await verifySmartHealthCard([qr(proof)], options);
  expect(result).toMatchObject({ issuerUrl: iss, issuerName: row.issuer.name, keyId: kid, validFrom: "2026-08-31T23:00:00.000Z",
    validUntil: null, snapshotTime: time, lastRetrieved: time, historical: false, sharedKey: false });
  expect(result.fields.map(f => f.value)).toEqual(expect.arrayContaining(["June", "Sample", "1980-03-05", "2021-05-05", "207"]));
  expect(result).not.toHaveProperty("vc");
  expect(parseChunk(first)).toMatchObject({ index: 1, total: 2 });
  expect(assembleChunks([second, second])).toMatchObject({ received: 1, total: 2, complete: false, jws: null });
  expect(assembleChunks([second, first])).toEqual({ received: 2, total: 2, complete: true, jws: proof });
  await expect(verifySmartHealthCard([second, first], options)).resolves.toEqual(result);
  await expect(verifyHealthCardFile(file(proof), options)).resolves.toEqual(result);
  await expect(verifySmartHealthCard([qr(proof)])).rejects.toMatchObject({ code: "unknown" });
  expect(network).not.toHaveBeenCalled();
});

it("rejects malformed or oversized inputs and conflicting or missing chunks", async () => {
  for (const value of ["shc:/", "shc:/1", "shc:/00\n", "shc:/99", "shc:/02", "shc:/1/1/00", "shc:/0/2/00",
    "shc:/3/2/00", "shc:/01/2/00", "shc:/1/17/00", qr("a".repeat(1196)), "shc:/1/2/" + digits("a".repeat(1192))]) {
    expect(() => parseChunk(value)).toThrow();
  }
  await expect(verifySmartHealthCard([first])).rejects.toMatchObject({ code: "incomplete" });
  for (const extra of [first.replace("1/2/", "1/3/"), first + "00", qr(proof)]) {
    await expect(verifySmartHealthCard([first, extra])).rejects.toMatchObject({ code: "conflict" });
  }
  await expect(verifyHealthCardFile(new Uint8Array(MAX_HEALTH_CARD_FILE_BYTES + 1))).rejects.toMatchObject({ code: "format" });
  await expect(verifyHealthCardFile(file(proof, proof))).rejects.toMatchObject({ code: "multiple" });
});

it("requires one exact issuer and key, even for a thumbprint shared by multiple organizations", async () => {
  const other = { ...row, issuer: { iss: iss + "/branch", name: "Other issuer" } };
  const texts = [qr(proof)];
  await expect(verifySmartHealthCard(texts, directory(other, row))).resolves.toMatchObject({ issuerName: row.issuer.name, sharedKey: true });
  for (const issuerInfo of [[other], [row, row], [{ ...row, keys: [jwk, jwk] }], [{ ...row, keys: [] }],
    [{ ...row, keys: [{ ...jwk, kid: "A".repeat(43) }] }]]) {
    await expect(verifySmartHealthCard(texts, directory(...issuerInfo))).rejects.toMatchObject({ code: "unknown" });
  }
  const wrongKid = "a".repeat(43);
  const incorrect = signed({ header: { alg: "ES256", zip: "DEF", kid: wrongKid } });
  await expect(verifySmartHealthCard([qr(incorrect)], directory({ ...row, keys: [{ ...jwk, kid: wrongKid }] }))).rejects.toThrow();
  await expect(verifySmartHealthCard(texts, directory({ ...row, lastRetrieved: "2024-01-01T00:00:00Z" })))
    .resolves.toMatchObject({ historical: true, lastRetrieved: "2024-01-01T00:00:00Z" });
});

it("withholds all fields after signature changes, issuer redirection, header injection or validity failures", async () => {
  const altered = signed({ claims: { nbf: nbf + 1 } }).split(".");
  altered[2] = proof.split(".")[2];
  await expect(verifySmartHealthCard([qr(altered.join("."))], options)).rejects.toMatchObject({ code: "signature" });
  for (const header of [{ alg: "none" }, { zip: "GZIP" }, { jku: "https://attacker.example" }, { crit: ["example"] }]) {
    await expect(verifySmartHealthCard([qr(signed({ header: { alg: "ES256", zip: "DEF", kid, ...header } }))], options)).rejects.toThrow();
  }
  for (const claims of [{ nbf: nbf + 3601 }, { exp: now / 1000 }, { exp: "tomorrow" }, { nbf: undefined }]) {
    await expect(verifySmartHealthCard([qr(signed({ claims }))], options)).rejects.toMatchObject({ code: "validity" });
  }
  await expect(verifySmartHealthCard([qr(signed({ claims: { iss: iss + "/other" } }))], options)).rejects.toMatchObject({ code: "unknown" });
});

it("enforces matching revocation counters and the signed nbf cutoff for rid entries", async () => {
  const texts = [qr(signed({ claims: { vc: { ...vc, rid: "sample" } } }))];
  const revocations = (rids, ctr = 3) => directory({ ...row, keys: [{ ...jwk, crlVersion: "3" }], crls: [{ kid, method: "rid", ctr, rids }] });
  for (const value of ["sample", "sample." + (nbf + 1)]) {
    await expect(verifySmartHealthCard(texts, revocations([value]))).rejects.toMatchObject({ code: "revoked" });
  }
  await expect(verifySmartHealthCard(texts, revocations(["sample." + nbf, "other"]))).resolves.toMatchObject({ issuerUrl: iss });
  await expect(verifySmartHealthCard(texts, revocations([], 2))).rejects.toThrow();
});

it("rejects unsafe encodings and structures even if signed by the expected signer", async () => {
  const json = JSON.stringify({ iss, nbf, vc });
  const raw = deflateRawSync(json);
  for (const bytes of [deflateSync(json), raw.subarray(0, -1), Buffer.concat([raw, Buffer.from([0])]),
    deflateRawSync(json + " ".repeat(512 * 1024)), deflateRawSync(json.replace('{"iss":', '{"\\u0069ss":"secret","iss":'))]) {
    await expect(verifySmartHealthCard([qr(signed({ bytes }))], options)).rejects.toMatchObject({ code: "format" });
  }
  for (const malformed of [{ ...vc, type: ["other"] }, { ...vc, credentialSubject: {} },
    { ...vc, credentialSubject: { ...subject, fhirBundle: { ...bundle, entry: [] } } }]) {
    await expect(verifySmartHealthCard([qr(signed({ claims: { vc: malformed } }))], options)).rejects.toMatchObject({ code: "format" });
  }
});

it("keeps signed patient data out of parse errors and refuses inconsistent resource references", async () => {
  await expect(verifyHealthCardFile(Buffer.from('{"patient": "private patient data" xxx}'), options))
    .rejects.toMatchObject({ code: "format", message: "Unusable SMART Health Card" });
  const wrong = { ...shot, resource: { ...shot.resource, patient: { reference: "resource:9" } } };
  const unlinked = { ...shot, resource: { ...shot.resource, patient: undefined } };
  const observations = { fullUrl: "resource:1", resource: { resourceType: "Observation", status: "final",
    subject: { reference: patient.fullUrl }, code: { coding: [{ code: "test-code" }] }, effectiveDateTime: "2025-04-10",
    valueCodeableConcept: { coding: [{ code: "sample-result" }] } } };
  const read = entry => verifyHealthCardFile(file(signed({ claims: { vc: { ...vc,
    credentialSubject: { ...subject, fhirBundle: { ...bundle, entry } } } } })), options);
  for (const entry of [[patient, wrong], [patient, unlinked], [patient, shot, observations], [patient, { ...patient, fullUrl: "resource:2" }],
    [{ ...patient, resource: { ...patient.resource, birthDate: "fake\u202Edate" } }]]) {
    await expect(read(entry)).rejects.toMatchObject({ code: "format" });
  }
  const result = await read([patient, observations]);
  expect(result.fields.map(f => f.value)).toEqual(expect.arrayContaining(["test-code", "sample-result", "2025-04-10"]));
});

it("checks canonical encoded signature bytes and raw deflate limits using the file path", async () => {
  const valid = signed({ claims: { exp: nbf + 7200 } });
  await expect(verifyHealthCardFile(file(valid), options)).resolves.toMatchObject({ validUntil: "2026-09-01T01:00:00.000Z" });
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const nonCanonical = valid.slice(0, -1) + alphabet[alphabet.indexOf(valid.at(-1)) + 1];
  for (const jws of [valid + "=", nonCanonical, signed({ payload: " ".repeat(512 * 1024) + JSON.stringify({ iss, nbf, vc }) })]) {
    await expect(verifyHealthCardFile(file(jws), options)).rejects.toMatchObject({ code: "format" });
  }
});

const publishedUrl = iss + "/.well-known/jwks.json";
const { x: oldX, y: oldY } = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
const oldPoint = { ...point, x: oldX, y: oldY };
const oldKey = { ...jwk, ...oldPoint, kid: createHash("sha256").update(JSON.stringify(oldPoint)).digest("base64url") };
const listed = { ...row, keys: [oldKey] };
const current = directory(listed);

async function offer(pending = verifySmartHealthCard([qr(proof)], current)) {
  const error = await pending.catch(reason => reason);
  expect(error).toMatchObject({ code: "unknown", lookup: { issuerName: row.issuer.name, issuerUrl: iss,
    url: publishedUrl, confirm: expect.any(Function) } });
  expect(JSON.parse(JSON.stringify(error.lookup))).toEqual({ issuerName: row.issuer.name, issuerUrl: iss, url: publishedUrl });
  return error.lookup;
}

it("offers one consent-bound issuer key request for a new key without changing the local directory", async () => {
  const network = vi.fn(() => Promise.resolve(Response.json({ keys: [oldKey, jwk] })));
  vi.stubGlobal("fetch", network);
  const lookup = await offer(verifySmartHealthCard([second, first], current));
  expect(network).not.toHaveBeenCalled();
  const result = await lookup.confirm();
  expect(result).toMatchObject({ issuerUrl: iss, issuerName: listed.issuer.name, lookup: { url: publishedUrl },
    snapshotTime: time, historical: false, sharedKey: false });
  expect(result.fields.map(f => f.value)).toContain("1980-03-05");
  await expect(lookup.confirm()).rejects.toMatchObject({ code: "lookup" });
  const another = await offer(verifyHealthCardFile(file(proof), current));
  expect(network).toHaveBeenCalledExactlyOnceWith(publishedUrl, {
    mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    redirect: "error", signal: expect.any(AbortSignal),
  });
  expect(await another.confirm()).toEqual(result);
  expect(listed.keys).toEqual([oldKey]);
});

it("never offers a network fallback for an unlisted, ambiguous, empty or archived entry or a local verification failure", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const badProof = signed({ claims: { nbf: nbf + 1 } }).split(".");
  badProof[2] = proof.split(".")[2];
  const denied = async (entries, jws = proof) => {
    const error = await verifyHealthCardFile(file(jws), directory(...entries)).catch(reason => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty("lookup");
  };
  for (const entries of [[], [listed, listed], [{ ...listed, keys: [] }], [{ ...listed, keys: [oldKey, oldKey] }],
    [{ ...listed, lastRetrieved: "2021-01-01T00:00:00Z" }],
    [{ ...row, keys: [jwk, jwk] }], [{ ...row, keys: [{ ...jwk, use: "enc" }] }],
    [{ ...row, keys: [{ ...jwk, crlVersion: 1 }] }],
    [{ ...listed, crls: [{ kid, method: "rid", rids: ["blocked"], ctr: 1 }] }]]) await denied(entries);
  await denied([row], badProof.join("."));
  await denied([listed], signed({ claims: { exp: now / 1000 } }));
  await denied([listed], signed({ claims: { vc: { ...vc, rid: "***" } } }));
  await denied([listed], signed({ claims: { vc: { ...vc, credentialSubject: {} } } }));
  await denied([listed], signed({ header: { alg: "ES256", zip: "DEF", kid: "a".repeat(43) } }));
  await denied([listed], signed({ claims: { iss: iss + "/tracking" } }));
  await denied([listed], signed({ header: { alg: "ES256", zip: "DEF", kid, jku: "https://other.example" } }));
  const blocked = { ...row, keys: [{ ...jwk, crlVersion: "1" }], crls: [{ kid, method: "rid", ctr: 1, rids: ["blocked"] }] };
  await denied([blocked], signed({ claims: { vc: { ...vc, rid: "blocked" } } }));
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects noncanonical and nonpublic lookup addresses even when exactly listed", async () => {
  vi.stubGlobal("fetch", vi.fn());
  for (const address of ["http://issuer.example", "https://issuer.example:443", "https://localhost", "https://127.0.0.1",
    "https://printer.local", "https://app.internal", "https://someone@issuer.example", "https://xn--docs.example",
    iss + "/..", iss + "/.", iss + "//clinic", iss + "/%2e%2e", iss + "/%2f", iss + "/a\\b", iss + "?id=1", iss + "#frag"]) {
    const data = directory({ ...listed, issuer: { ...listed.issuer, iss: address } });
    const error = await verifyHealthCardFile(file(signed({ claims: { iss: address } })), data).catch(reason => reason);
    expect(error, address).toBeInstanceOf(Error);
    expect(error, address).not.toHaveProperty("lookup");
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("requires a single public verification key with the exact thumbprint and no unsupported revocation signal", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const changes = [
    { d: "secret" }, { key_ops: ["sign"] }, { use: "enc" }, { alg: "ES384" }, { crv: "P-384" }, { kty: "OKP" },
    { x: oldX, y: oldY }, { x: x + "=" }, { x: "A".repeat(43) }, { x5c: [] }, { crlVersion: 1 }, { revoked: true },
  ];
  const tooMany = [jwk, ...Array.from({ length: 64 }, (_, i) => ({ ...oldKey, kid: String(i) }))];
  const sets = [[], [oldKey], [jwk, jwk], [jwk, oldKey, oldKey], tooMany, ...changes.map(change => [{ ...jwk, ...change }])];
  for (const keys of sets) {
    const lookup = await offer();
    fetch.mockResolvedValueOnce(Response.json({ keys }));
    await expect(lookup.confirm()).rejects.toMatchObject({ code: "lookup" });
  }
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(Array(sets.length).fill(publishedUrl));
});

it("withholds fields for a tampered card and rechecks validity after consent", async () => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ keys: [{ ...jwk, key_ops: ["verify"] }] }))));
  const altered = signed({ claims: { nbf: nbf + 1 } }).split(".");
  altered[2] = proof.split(".")[2];
  const pending = await offer(verifyHealthCardFile(file(altered.join(".")), current));
  await expect(pending.confirm()).rejects.toMatchObject({ code: "signature" });

  vi.useFakeTimers();
  try {
    vi.setSystemTime(now);
    const expires = signed({ claims: { exp: now / 1000 + 1 } });
    const expiring = await offer(verifyHealthCardFile(file(expires), { snapshot: current.snapshot }));
    vi.setSystemTime(now + 1000);
    await expect(expiring.confirm()).rejects.toMatchObject({ code: "validity" });
  } finally { vi.useRealTimers(); }
});

it("fails closed on redirects, duplicate JSON, oversized replies or aborted requests without leaking response data", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const response = { keys: [jwk] };
  const redirected = Response.json(response);
  Object.defineProperty(redirected, "redirected", { value: true });
  const duplicate = JSON.stringify(response).replace("{", '{"k\\u0065ys":[],');
  for (const reply of [redirected, Response.json(response, { status: 401 }), new Response(duplicate),
    new Response(JSON.stringify(response) + " ".repeat(128 * 1024)), new Response("Fictional private details")]) {
    fetch.mockResolvedValueOnce(reply);
    const lookup = await offer();
    await expect(lookup.confirm()).rejects.toMatchObject({ code: "lookup", message: "Unusable SMART Health Card" });
  }
  vi.mocked(fetch).mockClear();
  const controller = new AbortController();
  fetch.mockResolvedValueOnce(Response.json(response));
  const late = (await offer()).confirm({ signal: controller.signal });
  controller.abort();
  await expect(late).rejects.toMatchObject({ code: "lookup" });
  await expect((await offer()).confirm({ signal: controller.signal })).rejects.toMatchObject({ code: "lookup" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
});

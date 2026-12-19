import { gzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { utf8 } from "../byteCodec.js";
import { forgetStatusList, readStatusCache, saveStatusList, startStatusSync, verifiedStatusCache } from "../registry/statusCache.js";
import { barcode, disposableKey, signDocument } from "./testSupport/barcode.js";
import { birthRecord, signRecord } from "./testSupport/birthRecord.js";
import { certificate, issuer, signedList, statusEntry, url } from "./testSupport/status.js";
import { verifyBirthCredential } from "./verify.js";
import { authenticateStatusList } from "./statusList.js";
import { evaluateStatus, statusEntries } from "./statusEntries.js";

const now = Date.parse("2026-12-15T08:00:00Z");
const signer = disposableKey();
const purposes = ["revocation", "suspension", "refresh"];
const encoded = value => utf8.encode(JSON.stringify(value));
const save = async (purpose, options, pair = signer) => saveStatusList(encoded(await signedList(pair, purpose, options)));
const verify = async (entry, pair = signer) => verifyBirthCredential(await barcode(await certificate(pair, entry)), null);

function marked() {
  const bytes = new Uint8Array(16384);
  bytes[0] = 0x81;
  bytes[1] = 0x80;
  bytes[16383] = 1;
  return bytes;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true, locks: { request: (_, run) => run() } });
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network request"); }));
  const store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: name => store.get(name) ?? null, setItem: (name, value) => store.set(name, value),
    removeItem: name => store.delete(name),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("keeps record flags independent of a cached revocation decision", async () => {
  const subject = birthRecord();
  const entry = statusEntry("revocation");
  await save("revocation", { bytes: marked() });
  for (const flag of [true, false]) {
    subject.deceased = flag;
    subject.amended = flag;
    const signed = await signRecord(subject, { signer, credentialStatus: entry });
    const result = await verifyBirthCredential(await barcode(signed), null);
    expect(result).toMatchObject({ proofValid: true, birthRecord: { deceased: flag, amended: flag },
      status: [{ purpose: "revocation", state: "set" }] });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("checks v1rc4 against the same cached lists and withholds status for a changed index", async () => {
  const entries = [statusEntry("revocation"), statusEntry("suspension")];
  const signed = await certificate(signer, entries, {
    "@context": ["https://www.w3.org/ns/credentials/v2", "https://w3id.org/vital-records/v1rc4"],
  });
  await save("revocation", { bytes: marked() });
  const result = await verifyBirthCredential(await barcode(signed), null);
  expect(result.proofValid).toBe(true);
  expect(result.status.map(item => [item.purpose, item.state])).toEqual([
    ["revocation", "set"], ["suspension", "unavailable"],
  ]);
  entries[0].statusListIndex = "9";
  expect(await verifyBirthCredential(await barcode(signed), null)).toEqual({ proofValid: false });
  expect(fetch).not.toHaveBeenCalled();
});

it("authenticates the QR and every list independently without sending a request or persisting a presentation", async () => {
  const entries = purposes.map(p => statusEntry(p));
  const signed = await certificate(signer, entries);
  const text = await barcode(signed);
  for (const purpose of purposes) await save(purpose, { bytes: marked() });
  const raw = readStatusCache();
  expect((await verifiedStatusCache(raw)).lists.every(list => list.savedAt === now)).toBe(true);
  const legacy = JSON.stringify(JSON.parse(raw).map(({ credential, publicKeyMultibase }) => ({ credential, publicKeyMultibase })));
  expect((await verifiedStatusCache(legacy)).lists.map(list => list.savedAt)).toEqual([undefined, undefined, undefined]);
  const result = await verifyBirthCredential(text, null);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, fields: [{ value: "Avery Example" }, { value: "2023-10-05" }] });
  expect(result.status.map(item => [item.purpose, item.state])).toEqual(purposes.map(p => [p, "set"]));
  entries[1].statusListIndex = "9";
  expect(await verifyBirthCredential(await barcode(signed), null)).toEqual({ proofValid: false });
  expect(readStatusCache()).toBe(raw);
  expect(raw).not.toMatch(/Avery|statusListIndex|credentialStatus/);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses MSB first, rejects out-of-range indexes and does not infer missing status", async () => {
  await save("revocation", { bytes: marked() });
  for (const index of [0, 7, 8, 131071, 1, 9, 131072, "9007199254740993123"]) {
    const { status } = await verify(statusEntry("revocation", String(index)));
    expect(status[0].state).toBe(index >= 131072 ? "unavailable" : [1, 9].includes(index) ? "unset" : "set");
  }
  const { status } = await verify(purposes.map(p => statusEntry(p)));
  expect(status.map(item => item.state)).toEqual(["set", "unavailable", "unavailable"]);
});

it("resolves a terse PDF417 index only within the 131072-bit partition and never visits the base URL", async () => {
  const base = "https://example.org/lists";
  const entries = statusEntries({ type: "TerseBitstringStatusListEntry", terseStatusListBaseUrl: base,
    terseStatusListIndex: 3851559041 }, true);
  expect(entries.map(item => [item.id, item.index])).toEqual(purposes.map(p => [base + "/" + p + "/29385", 8321]));
  const bits = new Uint8Array(16384);
  bits[1040] = 64;
  const list = await authenticateStatusList(await signedList(signer, "suspension", { bytes: bits,
    overrides: { id: entries[1].id } }));
  const result = { proofValid: true, issuer, publicKeyMultibase: signer.key.publicKeyMultibase, statusEntries: entries };
  const states = candidate => evaluateStatus(result, [candidate], now).map(item => item.state);
  expect(states(list)).toEqual(["unavailable", "set", "unavailable"]);
  expect(states({ ...list, bits: new Uint8Array(32768) })).toEqual(purposes.map(() => "unavailable"));
  expect(fetch).not.toHaveBeenCalled();
});

it("requires the same issuer, full key, list ID and purpose even with valid signatures", async () => {
  const entry = statusEntry("revocation");
  await save("revocation", {}, disposableKey());
  await save("revocation", { overrides: { issuer: "https://another.example/issuer" } });
  await save("suspension", { overrides: { id: entry.statusListCredential } });
  await save("revocation", { overrides: { id: url("wrong") } });
  expect((await verify(entry)).status).toEqual([{ purpose: "revocation", state: "unavailable" }]);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps stale evidence distinct from a clear bit, without extending the signed deadline on replay", async () => {
  const list = await signedList(signer, "refresh", { subject: { ttl: 2000 }, bytes: marked() });
  await saveStatusList(encoded(list));
  const entry = statusEntry("refresh");
  expect((await verify(entry)).status[0].state).toBe("set");
  vi.setSystemTime(now + 1000);
  await expect(saveStatusList(encoded(list))).rejects.toThrow();
  expect((await verify(entry)).status[0]).toMatchObject({ state: "stale", lastSet: true });
  vi.setSystemTime(now - 2000);
  expect((await verify(entry)).status[0].state).toBe("unavailable");
});

it.each(purposes)("resists rollback and conflicting versions for %s and permits only suspension to clear", async purpose => {
  await save(purpose, { bytes: marked() });
  await expect(save(purpose, { time: now - 2000 })).rejects.toThrow();
  await expect(save(purpose, {})).rejects.toThrow();
  const replacement = save(purpose, { time: now });
  if (purpose === "suspension") await replacement;
  else await expect(replacement).rejects.toThrow();
  const result = await verify(statusEntry(purpose));
  expect(result.status[0].state).toBe(purpose === "suspension" ? "unset" : "set");
});

it("rejects corrupt signatures on import and restore and removes damaged data locally", async () => {
  const list = await signedList(signer, "revocation");
  await saveStatusList(encoded(list));
  const raw = readStatusCache();
  list.credentialSubject.statusPurpose = "refresh";
  await expect(saveStatusList(encoded(list))).rejects.toThrow();
  expect(readStatusCache()).toBe(raw);
  localStorage.setItem("qred.w3c.status.v1", raw.replace('"statusPurpose":"revocation"', '"statusPurpose":"refresh"'));
  expect((await verifiedStatusCache()).damaged).toBe(true);
  expect((await verify(statusEntry("revocation"))).status[0].state).toBe("unavailable");
  await forgetStatusList();
  expect(readStatusCache()).toBeNull();
});

it("rejects ambiguous or unsupported entries without dropping an adverse purpose", () => {
  const entry = statusEntry("refresh");
  for (const change of [{ statusPurpose: "unknown" }, { statusSize: 2 }, { statusListIndex: 1 },
    { statusListIndex: "-1" }, { statusListIndex: "1.0" }, { id: entry.statusListCredential },
    { statusListCredential: "javascript:noop" }, { statusListCredential: "https://user@example.org" }]) {
    expect(() => statusEntries({ ...entry, ...change })).toThrow();
  }
  expect(() => statusEntries([entry, entry])).toThrow();
  expect(() => statusEntries([])).toThrow();
});

it("rejects invalid gzip, short, oversized, concatenated, truncated and noncanonical lists after signing", async () => {
  const gzip = gzipSync(marked());
  for (const encodedList of ["uAAAA", "u" + gzipSync(new Uint8Array(16383)).toString("base64url"),
    "u" + gzipSync(new Uint8Array(1048577)).toString("base64url"), "u" + gzip.toString("base64url") + "=",
    "u" + gzip.subarray(0, -1).toString("base64url"), "u" + Buffer.concat([gzip, gzip]).toString("base64url")]) {
    await expect(save("revocation", { subject: { encodedList } })).rejects.toThrow();
  }
  expect(readStatusCache()).toBeNull();
});

it("syncs only pinned mirrors at startup and hourly and keeps the signed copy after a failed refresh", async () => {
  const mirror = { path: "/registry/status/fictional.json", id: url("refresh"), purpose: "refresh", issuer,
    publicKeyMultibase: signer.key.publicKeyMultibase };
  const list = await signedList(signer, "refresh", { bytes: marked() });
  const timer = vi.fn(() => 1);
  vi.stubGlobal("setInterval", timer);
  fetch.mockResolvedValueOnce(new Response(encoded(list)));
  const stop = startStatusSync([{ ...mirror, path: "https://example.org/other" }, mirror]);
  try {
    await vi.waitFor(() => expect(readStatusCache()).toBeTruthy());
    expect(fetch).toHaveBeenCalledExactlyOnceWith(mirror.path, expect.objectContaining({
      mode: "same-origin", redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
    }));
    const [refresh, interval] = timer.mock.calls[0];
    expect(interval).toBe(3600000);
    const original = readStatusCache();
    const checked = await verify(statusEntry("refresh"));
    expect(checked.status[0].state).toBe("set");
    expect(fetch).toHaveBeenCalledTimes(1);
    const wrong = await signedList(disposableKey(), "refresh", { time: now });
    for (const response of [new Response(encoded(wrong)), new Response(encoded(await signedList(signer, "revocation"))),
      new Response(encoded(list), { status: 503 }), new Response(new Uint8Array(262145))]) {
      fetch.mockResolvedValueOnce(response);
      await refresh();
      expect(readStatusCache()).toBe(original);
    }
    expect(fetch).toHaveBeenCalledTimes(5);
    navigator.onLine = false;
    await refresh();
    expect(fetch).toHaveBeenCalledTimes(5);
  } finally { stop(); }
});

it("supports a DID assertion key without enrolling a key from an imported file", async () => {
  const did = "did:web:fictional.gov";
  const pair = disposableKey(did + "#records");
  const credential = await signedList(pair, "suspension", { overrides: { issuer: did } });
  await saveStatusList(encoded({ credential, publicKeyMultibase: pair.key.publicKeyMultibase }));
  const text = await barcode(await certificate(pair, statusEntry("suspension"), { issuer: did }));
  expect(await verifyBirthCredential(text, null)).toEqual({ proofValid: null, issuer: did, keyId: pair.key.id });
  const snapshot = { issuers: [{ id: did, keys: [pair.key] }] };
  const result = await verifyBirthCredential(text, snapshot);
  expect(result.proofValid).toBe(true);
  expect(result.status[0].state).toBe("unset");
});

it("withholds a superseded list when storage fills up and recovers only at or above the new version", async () => {
  const entry = statusEntry("revocation");
  await save("revocation", { time: now - 3000 });
  expect((await verify(entry)).status[0].state).toBe("unset");
  const limit = readStatusCache().length, original = localStorage.setItem;
  localStorage.setItem = (name, raw) => {
    if (raw.length > limit) throw Error("Quota exceeded");
    original(name, raw);
  };
  const bytes = marked();
  for (let i = 3; i < 900; i++) bytes[i] = i % 251;
  await expect(save("revocation", { time: now, bytes })).rejects.toThrow("Quota exceeded");
  expect((await verify(entry)).status[0].state).toBe("unavailable");
  localStorage.setItem = original;
  await expect(save("revocation", { time: now - 1000 })).rejects.toThrow();
  await save("revocation", { time: now, bytes });
  expect((await verify(entry)).status[0].state).toBe("set");
});

it("checks signed generic text status and treats lists from before the signature as stale", async () => {
  const options = { time: now - 1000, bytes: marked() };
  await save("refresh", options);
  const text = await signDocument(signer, {
    "@context": ["https://www.w3.org/ns/credentials/v2", { familyName: "https://schema.org/familyName" }],
    type: ["VerifiableCredential", "https://example.org/PermitCredential"],
    issuer, validFrom: new Date(now).toISOString(), credentialSubject: { familyName: "Doe" },
    credentialStatus: statusEntry("refresh"),
  }, { type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019", proofPurpose: "assertionMethod",
    created: new Date(now).toISOString() });
  expect((await verifyBirthCredential(text, null)).status[0].state).toBe("stale");
  await save("refresh", { ...options, time: now });
  const result = await verifyBirthCredential(text, null);
  expect(result).toMatchObject({ proofValid: true, generic: true, issuerTrusted: false });
  expect(result.status[0]).toMatchObject({ state: "set", purpose: "refresh" });
});

it("never dereferences contexts or accepts untrusted proof types, future lists, or duplicate JSON members", async () => {
  const list = await signedList(signer, "revocation");
  for (const candidate of [
    { ...list, "@context": [list["@context"][0], "https://other.example/context"] },
    { ...list, proof: { ...list.proof, proofPurpose: "authentication" } },
    { ...list, proof: [list.proof, list.proof] },
    await signedList(signer, "revocation", { time: now + 1000 }),
    await signedList(signer, "revocation", { time: now - 3600000 }),
  ]) await expect(saveStatusList(encoded(candidate))).rejects.toThrow();
  await expect(saveStatusList(utf8.encode(JSON.stringify(list).replace('{"@context"', '{"id":"ignored","@context"')))).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(readStatusCache()).toBeNull();
});

it("rejects entries that share an RDF subject even when the signature verifies", async () => {
  // A shared identifier merges separate purpose and index statements in the signed RDF graph.
  const entries = ["revocation", "suspension"].map((purpose, index) =>
    ({ ...statusEntry(purpose, String(index)), id: "https://hospital.example/entries/shared" }));
  const text = await barcode(await certificate(signer, entries));
  await expect(verifyBirthCredential(text, null)).rejects.toThrow();
  entries[1].id = "https://hospital.example/entries/distinct";
  expect((await verify(entries)).proofValid).toBe(true);
});

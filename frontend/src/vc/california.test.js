import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkCaliforniaStatus } from "../../scripts/checkCaliforniaStatus.mjs";
import { californiaDay, californiaSources, refreshCalifornia, setCaliforniaUpdates,
  startCaliforniaUpdates } from "../registry/californiaStatus.js";
import { readStatusCache, saveStatusList, verifiedStatusCache } from "../registry/statusCache.js";
import { utf8 } from "../byteCodec.js";
import { caBases, caEntries, caExpired, caIssuer, caKey, caLength, caMethod } from "./california.js";
import { card, revocations, signedCard } from "./testSupport/california.js";
import { disposableKey } from "./testSupport/barcode.js";
import { verifyLicenseCredential } from "./verifyLicense.js";

const { signer } = await vi.hoisted(async () => {
  const { disposableKey } = await import("./testSupport/barcode.js");
  return { signer: disposableKey("did:web:credentials.dmv.ca.gov#vm-vcb-1") };
});
vi.mock("./california.js", async original => ({ ...await original(), caKey: signer.key.publicKeyMultibase }));

const date = Date.parse("2026-12-15T12:20:00Z");
const bytes = value => utf8.encode(JSON.stringify(value));
const response = value => new Response(bytes(value), { headers: { "Cache-Control": "public, max-age=300, s-maxage=300" } });
const did = { id: caIssuer, verificationMethod: [{ id: caMethod, controller: caIssuer, type: "Multikey",
  publicKeyMultibase: caKey }], assertionMethod: [caMethod] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true, locks: { request: (_, run) => run() } });
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network request"); }));
  const storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: name => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value),
    removeItem: name => storage.delete(name),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("verifies California ZCE with its own table, key and signed fields, independently of revocation", async () => {
  const barcode = await signedCard(signer);
  const result = await verifyLicenseCredential(barcode);
  expect(result).toMatchObject({ proofValid: true, issuerTrusted: false, caExpiry: "2030-01-30",
    status: [{ purpose: "revocation", state: "unavailable" }] });
  expect(result.statusEntries).toMatchObject([{ id: caBases[0] + "/revocation/57", index: 41319687 }]);
  expect(result.fields.map(field => field.id)).toEqual(["DAC", "DCS", "DAQ", "DBA", "DAJ"]);
  expect(result.unsigned.map(field => field.id)).toEqual(["DBD"]);
  const list = await revocations(signer);
  await saveStatusList(bytes(list));
  expect((await verifyLicenseCredential(barcode)).status[0].state).toBe("set");
  await expect(saveStatusList(bytes(await revocations(signer, { time: date, index: null })))).rejects.toThrow();
  vi.setSystemTime(date + 86400000);
  expect((await verifyLicenseCredential(barcode)).status[0]).toMatchObject({ state: "stale", lastSet: true });
  for (const changed of [barcode.replace("TEST1234", "TEST1235"), barcode.replace("2030", "2031"),
    await signedCard(disposableKey())]) {
    expect(await verifyLicenseCredential(changed)).toEqual({ proofValid: false });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects missing or ambiguous ZCE, wrong jurisdiction, test infrastructure and wrong list size", async () => {
  expect((await verifyLicenseCredential(card(undefined, "09282025"))).noCredential).toBe(true);
  expect(await verifyLicenseCredential(card())).toEqual({ missingSignature: true });
  const barcode = await signedCard(signer);
  for (const data of [card(""), card("AAAA"), barcode.replace("DAJCA", "DAJWA"), barcode.replace("636014", "636015"),
    barcode.replace("ZCABLU", "ZCEBLU"), barcode.replace("09292025", "09322025"),
    await signedCard(signer, { issuer: "did:web:uat-credentials.dmv.ca.gov" })]) {
    await expect(verifyLicenseCredential(data)).rejects.toThrow();
  }
  const entry = { type: "TerseBitstringStatusListEntry", terseStatusListIndex: 2 ** 32 - 1, terseStatusListBaseUrl: caBases[0] };
  expect(caEntries(entry)[0].index).toBe(caLength - 1);
  expect(() => caEntries({ ...entry, terseStatusListIndex: 2 ** 32 })).toThrow();
  expect(() => caEntries({ ...entry, terseStatusListBaseUrl: caBases[0] + ".example" })).toThrow();
  for (const length of [16384, 2 ** 23 - 1, 2 ** 23 + 1]) {
    await expect(saveStatusList(bytes(await revocations(signer, { length })))).rejects.toThrow();
  }
  expect(readStatusCache()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["2026-03-08T11:20:00Z", "2026-11-01T12:20:00Z"])("changes slots at 04:20 Pacific on %s", instant => {
  const t = Date.parse(instant);
  expect(californiaDay(t - 1)).toBe(new Date(t - 86400000).toISOString().slice(0, 10));
  expect(californiaDay(t)).toBe(instant.slice(0, 10));
  expect(caExpired("2026-11-01", Date.parse("2026-11-02T07:59:59Z"))).toBe(false);
  expect(caExpired("2026-11-01", Date.parse("2026-11-02T08:00:00Z"))).toBe(true);
});

it("refreshes once per Pacific day after consent, skips scans and preserves evidence on failure", async () => {
  const stop = startCaliforniaUpdates();
  stop();
  await refreshCalifornia();
  expect(fetch).not.toHaveBeenCalled();
  const list = await revocations(signer, { id: californiaSources[0].id });
  fetch.mockImplementation(() => response(list));
  setCaliforniaUpdates(true);
  navigator.onLine = false;
  await refreshCalifornia();
  expect(fetch).not.toHaveBeenCalled();
  navigator.onLine = true;
  await refreshCalifornia();
  const raw = readStatusCache();
  expect((await verifiedStatusCache()).lists[0].id).toBe(list.id);
  await refreshCalifornia();
  expect(fetch).toHaveBeenCalledTimes(californiaSources.length);
  expect(fetch).toHaveBeenCalledWith(list.id, expect.objectContaining({ credentials: "omit",
    redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", mode: "cors" }));
  vi.setSystemTime(date + 86400000);
  fetch.mockImplementation(() => new Response(bytes(list), { headers: { "Cache-Control": "no-store" } }));
  await refreshCalifornia();
  setCaliforniaUpdates(false);
  await refreshCalifornia(true);
  expect(fetch).toHaveBeenCalledTimes(2 * californiaSources.length);
  expect(readStatusCache()).toBe(raw);
});

it("checks the live source contract without persisting data in CI and rejects key drift and bad lists", async () => {
  const lists = await Promise.all(californiaSources.map(source => revocations(signer, { id: source.id })));
  fetch.mockImplementation(url => response(lists.find(list => list.id === url) ?? did));
  await checkCaliforniaStatus();
  expect(readStatusCache()).toBeNull();
  fetch.mockImplementationOnce(() => response({ ...did, assertionMethod: [] }));
  await expect(checkCaliforniaStatus()).rejects.toThrow();
  lists[0].validFrom = new Date(date - 5000).toISOString();
  await expect(checkCaliforniaStatus()).rejects.toThrow();
});

it("runs the opted-in timer at the Pacific boundary and cancels a download on opt-out", async () => {
  vi.useRealTimers();
  vi.useFakeTimers();
  vi.setSystemTime(date - 1000);
  const pending = Promise.withResolvers();
  fetch.mockRejectedValueOnce(Error()).mockReturnValueOnce(pending.promise);
  const stop = startCaliforniaUpdates();
  try {
    setCaliforniaUpdates(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    const signal = fetch.mock.calls[1][1].signal;
    setCaliforniaUpdates(false);
    expect(signal.aborted).toBe(true);
    pending.resolve(response({}));
    await vi.advanceTimersByTimeAsync(86400000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readStatusCache()).toBeNull();
  } finally { stop(); }
});

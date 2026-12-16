import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadList, publicDeadline, publishList } from "../../scripts/publishStatusLists.mjs";
import mirrors from "../registry/statusMirrors.json" with { type: "json" };
import { readStatusCache, refreshStatusLists, saveStatusList, startStatusSync, statusDay,
  verifiedStatusCache } from "../registry/statusCache.js";
import { signedList } from "./testSupport/status.js";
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
  expect(statusDay(t - 1)).toBe(new Date(t - 86400000).toISOString().slice(0, 10));
  expect(statusDay(t)).toBe(instant.slice(0, 10));
  expect(caExpired("2026-11-01", Date.parse("2026-11-02T07:59:59Z"))).toBe(false);
  expect(caExpired("2026-11-01", Date.parse("2026-11-02T08:00:00Z"))).toBe(true);
});

const california = mirrors.find(item => item.issuer === caIssuer);
const source = { ...california, publicKeyMultibase: caKey };

it("keeps the production mirror, partition and card proof on the same reviewed pins", async () => {
  const { caKey: liveKey } = await vi.importActual("./california.js");
  expect(california).toMatchObject({ publicKeyMultibase: liveKey, id: caBases[0] + "/revocation/39",
    purpose: "revocation", publish: { verificationMethod: caMethod } });
  expect(new Set(mirrors.map(item => item.path)).size).toBe(mirrors.length);
});

it("automatically saves the same fixed first-party copy with no preference or document and retries on reconnect", async () => {
  const list = await revocations(signer, { id: source.id });
  const tick = vi.fn(() => 1);
  vi.stubGlobal("setInterval", tick);
  fetch.mockImplementation(() => new Response(bytes(list), { headers: { "X-QRed-Updated": String(date) } }));
  navigator.onLine = false;
  const stop = startStatusSync([source]);
  try {
    await tick.mock.calls[0][0]();
    expect(fetch).not.toHaveBeenCalled();
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(readStatusCache()).toBeTruthy());
    const raw = readStatusCache();
    expect((await verifiedStatusCache()).lists[0].id).toBe(list.id);
    await tick.mock.calls[0][0]();
    const barcode = await signedCard(signer);
    expect((await verifyLicenseCredential(barcode)).status[0].state).toBe("unavailable");
    expect(fetch).toHaveBeenCalledExactlyOnceWith(source.path, expect.objectContaining({ credentials: "omit",
      redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", mode: "same-origin" }));
    vi.setSystemTime(date + 86400000);
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await tick.mock.calls[0][0]();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readStatusCache()).toBe(raw);
    expect(await refreshStatusLists([source])).toBe(0);
    expect(readStatusCache()).toBe(raw);
  } finally { stop(); }
});

it("aborts downloads on shutdown and ignores later online events", async () => {
  const pending = Promise.withResolvers();
  fetch.mockReturnValueOnce(pending.promise);
  const stop = startStatusSync();
  const signal = fetch.mock.calls[0][1].signal;
  stop();
  expect(signal.aborted).toBe(true);
  pending.resolve(response({}));
  window.dispatchEvent(new Event("online"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(readStatusCache()).toBeNull();
});

it("checks the source without persisting data in CI and rejects changed pins, key drift and bad signatures", async () => {
  const list = await revocations(signer, { id: source.id });
  fetch.mockImplementation(url => response(url === source.id ? list : did));
  const snapshot = await downloadList(source);
  expect(snapshot.expires).toBe(date + 300000);
  expect(snapshot.bytes).toEqual(bytes(list));
  expect(readStatusCache()).toBeNull();
  fetch.mockImplementationOnce(() => response({ ...did, assertionMethod: [] }));
  await expect(downloadList(source)).rejects.toThrow();
  await expect(downloadList({ ...source, purpose: "suspension" })).rejects.toThrow();
  list.validFrom = new Date(date - 5000).toISOString();
  await expect(downloadList(source)).rejects.toThrow();
});

it("expires public copies at the earliest shared or signed deadline and fails closed on ambiguous caching", () => {
  for (const policy of ["", "max-age=300", "public", "public,max-age=300,private", "public,max-age=100,no-cache",
    "public,max-age=300,no-store", "public,max-age=300,s-maxage=0", "public,max-age=1,max-age=2", "public,max-age=-1"]) {
    expect(() => publicDeadline(new Headers({ "Cache-Control": policy }), date)).toThrow();
  }
  const headers = new Headers({ "Cache-Control": "public, max-age=400, s-maxage=300", Age: "60" });
  expect(publicDeadline(headers, date)).toBe(date + 240000);
  headers.set("Date", new Date(date - 100000).toUTCString());
  expect(publicDeadline(headers, date)).toBe(date + 200000);
  headers.set("Age", "300");
  expect(() => publicDeadline(headers, date)).toThrow();
});

it("publishes original bytes for another jurisdiction and saves its signed suspension list offline", async () => {
  const issuer = "did:web:fictional.gov";
  const key = disposableKey(issuer + "#assert");
  const list = await signedList(key, "suspension", { overrides: { issuer }, subject: { ttl: 120000 } });
  const other = { path: "/registry/status/other.json", issuer, id: list.id, purpose: "suspension",
    publicKeyMultibase: key.key.publicKeyMultibase, publish: {
      verificationMethod: key.key.id, didDocument: "https://fictional.gov/.well-known/did.json" } };
  const document = { id: issuer, assertionMethod: [key.key.id], verificationMethod: [
    { type: "Multikey", id: key.key.id, controller: issuer, publicKeyMultibase: other.publicKeyMultibase }] };
  const env = { ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request" };
  const mirror = "https://qred.org" + other.path;
  const empty = () => new Response(null, { status: 204, headers: { "X-QRed-Mirror": "1" } });
  fetch.mockImplementation(url => {
    if (url === mirror) return empty();
    if (url === other.publish.didDocument) return response(document);
    if (url === other.id) return response(list);
    if (url instanceof URL && url.searchParams.has("audience")) return response({ value: "publish" });
    throw Error();
  });
  await publishList(other, env);
  const [, options] = fetch.mock.calls.at(-1);
  expect(fetch.mock.calls.at(-1)[0]).toBe(mirror);
  expect(options).toMatchObject({ method: "PUT", redirect: "error", headers: {
    Authorization: "Bearer publish", "X-QRed-Expires": String(date + 119000) } });
  expect(options.body).toEqual(bytes(list));
  for (const [, request] of fetch.mock.calls.slice(0, 3)) expect(request.headers).toBeUndefined();
  fetch.mockResolvedValueOnce(new Response(options.body));
  expect(await refreshStatusLists([other])).toBe(1);
  expect((await verifiedStatusCache()).lists[0].issuer).toBe(issuer);
  const newer = await signedList(key, "suspension", { overrides: { issuer }, time: date });
  fetch.mockClear().mockResolvedValueOnce(new Response(bytes(newer), { headers: { "X-QRed-Mirror": "1" } }));
  await expect(publishList(other, env)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not repeat a completed mirror check on a brief reconnect while checking another credential", async () => {
  fetch.mockResolvedValue(new Response(null, { status: 204 }));
  const tick = vi.fn(() => 1);
  vi.stubGlobal("setInterval", tick);
  const stop = startStatusSync([source]);
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    window.dispatchEvent(new Event("online"));
    expect(fetch).toHaveBeenCalledTimes(1);
    navigator.onLine = false;
    vi.setSystemTime(date + 3600000);
    await tick.mock.calls[0][0]();
    expect(fetch).toHaveBeenCalledTimes(1);
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { stop(); }
});

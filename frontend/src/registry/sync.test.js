import { createHash, generateKeyPairSync } from "node:crypto";
import { CompactSign } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freshness, MAX_BYTES } from "./protocol.js";

const authority = "example", key = "qred.registry.v1." + authority;
const hour = 3600000, now = Date.parse("2026-12-10T12:00:00Z");
const date = hours => new Date(now + hours * hour).toISOString();
const signer = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const original = signer(), replacement = signer(), pq = generateKeyPairSync("ml-dsa-65");
const config = ({ publicKey }) => ({
  authority, minimumVersion: 1, anchors: [{ kid: "test", jwk: publicKey.export({ format: "jwk" }) }],
});

function signed(version, overrides = {}, pair = original) {
  const payload = { schema: 1, authority, version, issuedAt: date(-1), refreshAfter: date(2),
    expiresAt: date(4), issuers: [], ...overrides };
  const alg = pair.publicKey.asymmetricKeyType === "ml-dsa-65" ? "ML-DSA-65" : "ES256";
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg, typ: "qred-issuer-registry+jws", kid: "test" }).sign(pair.privateKey);
}

const cleanup = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("navigator", { onLine: true, locks: { request: vi.fn((name, options, fn) => fn()) } });
  const cache = new Map();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn(name => cache.get(name) ?? null), setItem: vi.fn((name, value) => cache.set(name, value)),
  });
  vi.stubGlobal("setInterval", vi.fn(() => 123));
  vi.stubGlobal("clearInterval", vi.fn());
});
afterEach(() => {
  while (cleanup.length) cleanup.pop()();
  vi.doUnmock("./config.js");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function tab(pins = config(original)) {
  vi.resetModules();
  vi.doMock("./config.js", () => ({ registryConfig: pins }));
  const sync = await import("./sync.js");
  const checks = { ...await import("./protocol.js"), ...await import("../vc/authorization.js") };
  const stop = sync.startRegistrySync();
  cleanup.push(stop);
  return { ...sync, ...checks, stop, refresh: setInterval.mock.calls.at(-1)?.[0] };
}

it("does not request or restore a registry in an unconfigured build", async () => {
  const page = await tab(null);
  expect(page.getRegistrySnapshot()).toBeNull();
  expect(localStorage.getItem).not.toHaveBeenCalled();
  expect(setInterval).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("downloads only the fixed public file at startup and hourly, retaining it through offline reload and expiry", async () => {
  const token = await signed(7);
  fetch.mockResolvedValueOnce(new Response(token));
  const page = await tab();
  const changed = vi.fn(), unsubscribe = page.subscribeRegistry(changed);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledWith("/registry/issuers.jws", {
    signal: expect.any(AbortSignal), mode: "same-origin", credentials: "omit", referrerPolicy: "no-referrer",
    cache: "no-store", redirect: "error",
  });
  expect(setInterval).toHaveBeenCalledWith(expect.any(Function), hour);
  expect(JSON.parse(localStorage.getItem(key))).toEqual({ token, version: 7, issuedAt: date(-1) });
  const previous = page.getRegistrySnapshot();
  expect(freshness(previous)).toBe("current");
  expect(page.getLastRegistryCheck(previous)).toBeGreaterThanOrEqual(now);
  expect(page.getLastRegistryCheck(previous)).toBeLessThanOrEqual(Date.now());
  expect(() => previous.issuers.push({})).toThrow();
  expect(page.getRegistrySnapshot()).toBe(previous);
  expect(fetch).toHaveBeenCalledOnce();
  unsubscribe();
  fetch.mockRejectedValueOnce(Error("offline"));
  await page.refresh();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(page.getRegistrySnapshot()).toBe(previous);
  page.stop();
  expect(clearInterval).toHaveBeenCalledWith(123);

  navigator.onLine = false;
  vi.setSystemTime(now + 2 * hour);
  const offline = await tab();
  await vi.waitFor(() => expect(freshness(offline.getRegistrySnapshot())).toBe("stale"));
  vi.setSystemTime(now + 4 * hour);
  const expired = await tab();
  await vi.waitFor(() => expect(freshness(expired.getRegistrySnapshot())).toBe("expired"));
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("rejects rollback, conflicting versions, invalid signing times, forgeries and oversized streaming responses", async () => {
  fetch.mockResolvedValueOnce(new Response(await signed(3)));
  const page = await tab();
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(3));
  const previous = localStorage.getItem(key);
  for (const response of [
    new Response(await signed(2)), new Response(await signed(3, { expiresAt: date(5) })),
    new Response(await signed(4, { issuedAt: date(-2) })),
    new Response(await signed(4, { issuedAt: date(1) })),
    new Response(await signed(4, { issuedAt: date(-0.9), refreshAfter: date(-0.5), expiresAt: date(0) })),
    new Response(await signed(4, {}, replacement)),
    new Response(await signed(4), { status: 206 }),
    new Response(await signed(4), { headers: { "content-length": MAX_BYTES + 1 } }),
  ]) {
    fetch.mockResolvedValueOnce(response);
    await page.refresh();
    expect(localStorage.getItem(key)).toBe(previous);
    expect(page.getRegistrySnapshot().version).toBe(3);
  }
  const cancel = vi.fn();
  fetch.mockResolvedValueOnce(new Response(new ReadableStream({
    start(stream) { stream.enqueue(new Uint8Array(MAX_BYTES)); stream.enqueue(Uint8Array.of(1)); },
    cancel,
  })));
  await page.refresh();
  expect(cancel).toHaveBeenCalledOnce();
  expect(localStorage.setItem.mock.calls.filter(([name]) => name === key)).toHaveLength(1);

  fetch.mockResolvedValueOnce(new Response(await signed(4)));
  await page.refresh();
  expect(page.getRegistrySnapshot().version).toBe(4);
});

// The active anchor can change while an older signed snapshot is in
// storage. Preserve its version floor without trusting its contents.
it.each([["ES256", replacement], ["ML-DSA-65", pq]])(
  "reauthenticates cached bytes and keeps the version floor when rotating to a new %s key", async (_alg, next) => {
    fetch.mockResolvedValueOnce(new Response(await signed(9)));
    const first = await tab();
    await vi.waitFor(() => expect(first.getRegistrySnapshot()?.version).toBe(9));
    first.stop();
    fetch.mockResolvedValueOnce(new Response(await signed(8, {}, next)));
    const rotated = await tab(config(next));
    await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledTimes(2));
    expect(rotated.getRegistrySnapshot()).toBeNull();
    expect(localStorage.setItem.mock.calls.filter(([name]) => name === key)).toHaveLength(1);
    fetch.mockResolvedValueOnce(new Response(await signed(10, {}, next)));
    await rotated.refresh();
    expect(rotated.getRegistrySnapshot().version).toBe(10);
    // The previous signer with the same kid and a higher version cannot overwrite the migrated cache.
    const stored = localStorage.getItem(key);
    fetch.mockResolvedValueOnce(new Response(await signed(11)));
    await rotated.refresh();
    expect(localStorage.getItem(key)).toBe(stored);
    expect(rotated.getRegistrySnapshot().version).toBe(10);
  });

// A slow response in a second tab must compare against the latest
// durable version inside the lock, even before its storage event arrives.
it("serializes competing commits and reauthenticates the winning tab's snapshot locally", async () => {
  const blocked = Promise.withResolvers();
  navigator.locks.request.mockImplementationOnce((name, options, fn) => blocked.promise.then(fn));
  fetch.mockResolvedValueOnce(new Response(await signed(5)));
  const slow = await tab();
  await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledOnce());
  fetch.mockResolvedValueOnce(new Response(await signed(6)));
  const latest = await tab();
  await vi.waitFor(() => expect(latest.getRegistrySnapshot()?.version).toBe(6));
  blocked.resolve();
  await navigator.locks.request.mock.results[0].value;
  expect(localStorage.setItem.mock.calls.filter(([name]) => name === key)).toHaveLength(1);
  expect(slow.getRegistrySnapshot()).toBeNull();
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  await vi.waitFor(() => expect(slow.getRegistrySnapshot()?.version).toBe(6));
  expect(fetch).toHaveBeenCalledTimes(2);
});

// Changing the unauthenticated wrapper alone must not let a replay
// bypass the version embedded in the stored signed payload.
it("fails closed on inconsistent or unreadable rollback metadata", async () => {
  const tampered = JSON.stringify({ version: 1, issuedAt: date(-1), token: await signed(8) });
  localStorage.setItem(key, tampered);
  fetch.mockResolvedValueOnce(new Response(await signed(7)));
  const page = await tab();
  await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledOnce());
  expect(localStorage.getItem(key)).toBe(tampered);
  expect(page.getRegistrySnapshot()).toBeNull();
  localStorage.setItem(key, "{");
  fetch.mockResolvedValueOnce(new Response(await signed(9)));
  await page.refresh();
  expect(localStorage.getItem(key)).toBe("{");
  expect(page.getRegistrySnapshot()).toBeNull();
});

it("recovers a corrupt cached signature only for exactly the same signed content or a newer version", async () => {
  const forged = await signed(3, {}, replacement);
  localStorage.setItem(key, JSON.stringify({ version: 3, issuedAt: date(-1), token: forged }));
  fetch.mockResolvedValueOnce(new Response(await signed(3, { refreshAfter: date(3) })));
  const page = await tab();
  await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledOnce());
  expect(page.getRegistrySnapshot()).toBeNull();
  expect(JSON.parse(localStorage.getItem(key)).token).toBe(forged);
  const good = await signed(3);
  fetch.mockResolvedValueOnce(new Response(good));
  await page.refresh();
  expect(page.getRegistrySnapshot().version).toBe(3);
  expect(JSON.parse(localStorage.getItem(key)).token).toBe(good);
});

// A newer list may revoke an issuer. Once authenticated, even a quota
// error must not leave an older approval visible in an open review.
it("withholds older authority on a failed write and recovers only the exact release or a successor", async () => {
  const original = await signed(3), replacement = await signed(4);
  fetch.mockResolvedValueOnce(new Response(original));
  const page = await tab();
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(3));
  const listener = vi.fn();
  page.subscribeRegistry(listener);
  const space = localStorage.getItem(key).length;
  localStorage.setItem.mockImplementationOnce(() => { throw Error("out of space"); });
  fetch.mockResolvedValueOnce(new Response(replacement));
  await page.refresh();
  expect(page.getRegistrySnapshot()).toBeNull();
  expect(listener).toHaveBeenCalledOnce();
  expect(JSON.parse(localStorage.getItem(key)).token).toBe(original);
  expect(localStorage.getItem(key).length).toBeLessThanOrEqual(space);

  fetch.mockResolvedValueOnce(new Response(original));
  const reopened = await tab();
  await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledTimes(3));
  expect(reopened.getRegistrySnapshot()).toBeNull();
  fetch.mockResolvedValueOnce(new Response(await signed(4, { expiresAt: date(5) })));
  await reopened.refresh();
  expect(reopened.getRegistrySnapshot()).toBeNull();
  fetch.mockResolvedValueOnce(new Response(replacement));
  await reopened.refresh();
  expect(reopened.getRegistrySnapshot()?.version).toBe(4);
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(4));
});

it("blocks fallback in memory even when storage is entirely unwritable", async () => {
  fetch.mockResolvedValueOnce(new Response(await signed(3)));
  const page = await tab();
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(3));
  localStorage.setItem.mockImplementation(() => { throw Error("access denied"); });
  fetch.mockResolvedValueOnce(new Response(await signed(5)));
  await page.refresh();
  expect(page.getRegistrySnapshot()).toBeNull();
  expect(JSON.parse(localStorage.getItem(key)).version).toBe(3);
  window.dispatchEvent(new Event("pageshow"));
  fetch.mockResolvedValueOnce(new Response(await signed(4)));
  await page.refresh();
  expect(page.getRegistrySnapshot()).toBeNull();
});

it.each(["read", "lock"])("withdraws older authority on a %s failure during commit", async failure => {
  fetch.mockResolvedValueOnce(new Response(await signed(3)));
  const page = await tab();
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(3));
  if (failure === "read") localStorage.getItem.mockImplementationOnce(() => { throw Error("unreadable"); });
  else navigator.locks.request.mockRejectedValueOnce(Error("lock unavailable"));
  fetch.mockResolvedValueOnce(new Response(await signed(4)));
  await page.refresh();
  expect(page.getRegistrySnapshot()).toBeNull();
  fetch.mockResolvedValueOnce(new Response(await signed(5)));
  await page.refresh();
  expect(page.getRegistrySnapshot()?.version).toBe(5);
});

it("cancels outstanding work on teardown", async () => {
  fetch.mockResolvedValueOnce(new Response(await signed(3)));
  const page = await tab();
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(3));
  const delayed = Promise.withResolvers();
  fetch.mockReturnValueOnce(delayed.promise);
  const refresh = page.refresh();
  page.stop();
  expect(fetch.mock.calls.at(-1)[1].signal.aborted).toBe(true);
  delayed.resolve(new Response(await signed(5)));
  await refresh;
  expect(page.getRegistrySnapshot().version).toBe(3);
  expect(JSON.parse(localStorage.getItem(key)).version).toBe(3);
});

const method = "did:web:records.example#first";
const multibase = "zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR";
const active = { state: "active", effectiveAt: date(-5000), expiresAt: date(0.25) };
const office = { ...active, organization: "Example Registrar", id: "did:web:records.example",
  domain: "records.example", jurisdiction: "Fiction", credentialTypes: ["BirthCertificateCredential"],
  keys: [{ ...active, id: method, publicKeyMultibase: multibase }] };
const proof = { issuer: office.id, keyId: method, proofValid: true, publicKeyMultibase: multibase,
  credentialType: office.credentialTypes[0], from: now - hour, created: now - hour, until: now + hour };

function publication(version = 7, overrides = {}, pair = pq) {
  return signed(version, { schema: 2, issuedAt: date(-4000), refreshAfter: undefined, expiresAt: undefined,
    issuers: [office], ...overrides }, pair);
}

function serve(token, respond) {
  fetch.mockResolvedValueOnce(new Response(token)).mockImplementationOnce(async (path, options) => {
    const request = new Request(new URL(path, "https://example.org"), options);
    if (respond) return respond(request.headers.get("X-QRed-Nonce"));
    const { default: worker } = await import("../../worker/index.js");
    return worker.fetch(request, { ASSETS: { fetch: async () => new Response(token) } });
  });
}

it("checks unchanged signed content with the actual Worker, ages it on a monotonic clock and never restores live trust", async () => {
  vi.stubGlobal("isSecureContext", true);
  let elapsed = 0;
  vi.stubGlobal("performance", { now: () => elapsed });
  const token = await publication();
  serve(token);
  const page = await tab(config(pq));
  const decision = () => page.assessIssuer(proof, page.getRegistrySnapshot());
  await vi.waitFor(() => expect(decision().issuerTrusted).toBe(true));
  expect(fetch).toHaveBeenCalledTimes(2);
  const nonce = fetch.mock.calls[1][1].headers["X-QRed-Nonce"];
  expect(nonce).toMatch(/^[0-9a-f]{64}$/);
  expect(fetch.mock.calls[1]).toEqual(["/api/registry/freshness", {
    headers: { "X-QRed-Nonce": nonce }, signal: expect.any(AbortSignal), mode: "same-origin",
    redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
  }]);
  const cached = localStorage.getItem(key);
  expect(JSON.parse(cached)).toEqual({ version: 7, token, issuedAt: date(-4000) });
  const first = page.getRegistrySnapshot();
  expect(page.getLastRegistryCheck(first)).toBeGreaterThanOrEqual(now);
  expect(page.getLastRegistryCheck(first)).toBeLessThanOrEqual(Date.now());
  expect(page.freshness(first)).toBe("current");
  // A small wall-clock rewind must not extend the issuer's signed lifetime.
  elapsed = hour / 4;
  vi.setSystemTime(now + elapsed - 5000);
  expect(decision()).toMatchObject({ issuerTrusted: false, reason: "dates" });
  elapsed = hour;
  vi.setSystemTime(now + elapsed - 5000);
  expect(page.freshness(first)).toBe("stale");
  fetch.mockRejectedValueOnce(Error("no network"));
  await page.refresh();
  expect(page.getRegistrySnapshot()).toBe(first);
  expect(page.getLastRegistryCheck(first)).toBeLessThan(now + hour / 4);
  expect(decision()).toMatchObject({ issuerTrusted: false, recognized: true, reason: "listed" });
  serve(token);
  await page.refresh();
  expect(fetch.mock.calls.at(-1)[1].headers["X-QRed-Nonce"]).not.toBe(nonce);
  expect(page.freshness(page.getRegistrySnapshot())).toBe("current");
  expect(localStorage.setItem.mock.calls.filter(([name]) => name === key)).toHaveLength(1);
  expect(decision().reason).toBe("dates");
  expect(page.getLastRegistryCheck(page.getRegistrySnapshot())).toBe(now + elapsed - 5000);
  vi.setSystemTime(now);
  expect(page.freshness(page.getRegistrySnapshot())).toBe("stale");
  vi.setSystemTime(now + elapsed);
  expect(page.freshness(page.getRegistrySnapshot())).toBe("stale");
  page.stop();

  navigator.onLine = false;
  vi.setSystemTime(now);
  localStorage.setItem(key, JSON.stringify({ ...JSON.parse(cached), checkedAt: now }));
  const offline = await tab(config(pq));
  await vi.waitFor(() => expect(offline.getRegistrySnapshot()?.version).toBe(7));
  expect(offline.assessIssuer(proof, offline.getRegistrySnapshot())).toMatchObject({ issuerTrusted: false, reason: "listed" });
  expect(offline.getLastRegistryCheck(offline.getRegistrySnapshot())).toBeNull();
  for (const [altered, reason] of [[{ proofValid: false }, "unchecked"], [{ publicKeyMultibase: "wrong" }, "key"],
    [{ credentialType: "other" }, "type"], [{ created: undefined }, "undated"]]) {
    expect(offline.assessIssuer({ ...proof, ...altered }, offline.getRegistrySnapshot())).toMatchObject({ reason, issuerTrusted: false });
  }
});

it("withholds current authority for replayed, substituted, delayed or unavailable publication evidence", async () => {
  vi.stubGlobal("isSecureContext", true);
  let elapsed = 0;
  vi.stubGlobal("performance", { now: () => elapsed });
  const token = await publication();
  const sha256 = createHash("sha256").update(token).digest("hex");
  const response = (nonce, changes = {}) => Response.json({ nonce, checkedAt: now, sha256, ...changes });
  let replay;
  serve(token, nonce => {
    replay = nonce;
    return response(nonce, { sha256: "f".repeat(64) });
  });
  const page = await tab(config(pq));
  const current = () => page.freshness(page.getRegistrySnapshot());
  await vi.waitFor(() => expect(replay).toBeDefined());
  await fetch.mock.results.at(-1).value;
  await vi.waitFor(() => expect(current()).toBe("stale"));
  for (const check of [
    () => response(replay),
    nonce => response(nonce, { checkedAt: now - hour }),
    nonce => response(nonce, { checkedAt: now + hour }),
    nonce => response(nonce, { sha256: "0".repeat(64) }),
    nonce => response(nonce, { data: "x".repeat(512) }),
    () => new Response(null, { status: 503 }),
    () => { throw Error("offline"); },
    nonce => { elapsed += 12001; return response(nonce); },
  ]) {
    serve(token, check);
    await page.refresh();
    expect(current()).toBe("stale");
    expect(page.getRegistrySnapshot().version).toBe(7);
  }
  expect(fetch).toHaveBeenCalledTimes(18);
  serve(token);
  await page.refresh();
  expect(current()).toBe("current");
  // A later signed suspension takes effect even if the live endpoint goes down.
  serve(await publication(8, { issuers: [{ ...office, state: "suspended" }] }), () => { throw Error("offline"); });
  await page.refresh();
  expect(current()).toBe("stale");
  expect(page.assessIssuer(proof, page.getRegistrySnapshot())).toMatchObject({ issuerState: "suspended", issuerTrusted: false });
  const calls = fetch.mock.calls.length;
  for (const invalid of [token, await signed(9, {}, pq), await publication(8), await publication(9, { issuedAt: date(1) }),
    await publication(9, {}, original)]) {
    fetch.mockResolvedValueOnce(new Response(invalid));
    await page.refresh();
    expect(page.getRegistrySnapshot().version).toBe(8);
    expect(page.getRegistrySnapshot().issuers[0].state).toBe("suspended");
  }
  expect(fetch).toHaveBeenCalledTimes(calls + 5);
});

it("withholds authority across uncertain expiration and discards a late confirmation after a concurrent update", async () => {
  vi.stubGlobal("isSecureContext", true);
  let elapsed = 0;
  vi.stubGlobal("performance", { now: () => elapsed });
  const token = await publication(), pending = Promise.withResolvers();
  const sha256 = createHash("sha256").update(token).digest("hex");
  serve(token, nonce => {
    elapsed += 3000;
    return Response.json({ nonce, checkedAt: now, sha256 });
  });
  const page = await tab(config(pq));
  await vi.waitFor(() => expect(page.freshness(page.getRegistrySnapshot())).toBe("current"));
  const beforeExpiry = { ...proof, until: now + 2000 };
  expect(page.assessIssuer(beforeExpiry, page.getRegistrySnapshot())).toMatchObject({
    issuerTrusted: false, reason: "credential-dates",
  });
  expect(page.assessIssuer(proof, page.getRegistrySnapshot()).issuerTrusted).toBe(true);
  serve(token, async nonce => {
    await pending.promise;
    return Response.json({ nonce, checkedAt: now, sha256 });
  });
  const refresh = page.refresh();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
  const next = await publication(8, { issuers: [{ ...office, state: "revoked" }] });
  localStorage.setItem(key, JSON.stringify({ version: 8, token: next, issuedAt: date(-4000) }));
  // A queued storage event can arrive after the old challenge completes.
  // Recheck the durable token before publishing any live decision.
  pending.resolve();
  await refresh;
  expect(page.assessIssuer(proof, page.getRegistrySnapshot())).toMatchObject({ issuerState: "revoked", issuerTrusted: false });
});

it("uses only key dates for schema 3 and excludes even backdated claims online and offline", async () => {
  vi.stubGlobal("isSecureContext", true);
  const publicKey = { id: method, publicKeyMultibase: multibase, effectiveAt: date(-2), expiresAt: date(1) };
  const publish = (version, key) => publication(version, { schema: 3, issuers: [{ ...office, keys: [key] }] });
  serve(await publish(8, publicKey));
  const page = await tab(config(pq));
  const decision = (created, changes) => page.assessIssuer({ ...proof, created, ...changes }, page.getRegistrySnapshot());
  await vi.waitFor(() => expect(decision(now - hour).issuerTrusted).toBe(true));
  expect(decision(now - 2 * hour).issuerTrusted).toBe(true);
  expect(decision(now - 2 * hour - 1).reason).toBe("dates");
  expect(decision(undefined).issuerTrusted).toBe(false);
  serve(await publish(9, { ...publicKey, expiresAt: date(-1) }));
  await page.refresh();
  expect(decision(now - hour - 1)).toMatchObject({ reason: "historical", issuerTrusted: false });
  expect(decision(now - hour).reason).toBe("dates");
  expect(decision(now - hour + 1).reason).toBe("dates");

  // A leaked key can sign an arbitrary past date. An empty interval excludes
  // every claim while preserving the material for cryptographic checking.
  serve(await publish(10, { ...publicKey, expiresAt: publicKey.effectiveAt }));
  await page.refresh();
  for (const created of [undefined, now - 3 * hour, now - 2 * hour, now - hour, now]) {
    expect(decision(created)).toMatchObject({ reason: "excluded", issuerTrusted: false });
  }
  expect(decision(now, { publicKeyMultibase: "other" }).reason).toBe("key");
  expect(decision(now, { proofValid: null }).reason).toBe("unchecked");
  fetch.mockResolvedValueOnce(new Response(await publication(11)));
  await page.refresh();
  expect(page.getRegistrySnapshot().version).toBe(10);
  page.stop();
  navigator.onLine = false;
  const offline = await tab(config(pq));
  await vi.waitFor(() => expect(offline.getRegistrySnapshot()?.version).toBe(10));
  expect(offline.assessIssuer(proof, offline.getRegistrySnapshot())).toMatchObject({ reason: "excluded", issuerTrusted: false });
});

it("keeps the last successful check for display only, bound to the saved publication", async () => {
  vi.stubGlobal("isSecureContext", true);
  const token = await publication();
  serve(token);
  const first = await tab(config(pq));
  await vi.waitFor(() => expect(first.freshness(first.getRegistrySnapshot())).toBe("current"));
  const time = first.getLastRegistryCheck(first.getRegistrySnapshot());
  expect(time).toBeGreaterThanOrEqual(now);
  first.stop();
  vi.setSystemTime(now + 180 * 24 * hour);
  navigator.onLine = false;
  const offline = await tab(config(pq));
  await vi.waitFor(() => expect(offline.getRegistrySnapshot()?.version).toBe(7));
  expect(offline.getLastRegistryCheck(offline.getRegistrySnapshot())).toBe(time);
  const decision = page => page.assessIssuer(proof, page.getRegistrySnapshot());
  expect(decision(offline)).toMatchObject({ reason: "listed", issuerTrusted: false });
  offline.stop();

  // A rewritten timestamp, even for the correct fingerprint, is no evidence of current authority.
  const meta = "qred.registry.lastCheck.v1." + authority;
  const saved = JSON.parse(localStorage.getItem(meta));
  localStorage.setItem(meta, JSON.stringify({ ...saved, time: Date.now() }));
  const altered = await tab(config(pq));
  await vi.waitFor(() => expect(altered.getRegistrySnapshot()?.version).toBe(7));
  expect(altered.freshness(altered.getRegistrySnapshot())).toBe("stale");
  expect(decision(altered)).toMatchObject({ reason: "listed", issuerTrusted: false });
  altered.stop();

  const replacement = await publication(8);
  localStorage.setItem(key, JSON.stringify({ token: replacement, version: 8, issuedAt: date(-4000) }));
  const latest = await tab(config(pq));
  await vi.waitFor(() => expect(latest.getRegistrySnapshot()?.version).toBe(8));
  expect(latest.getLastRegistryCheck(latest.getRegistrySnapshot())).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("advances the displayed check time on an unchanged legacy download without extending signed deadlines", async () => {
  const token = await signed(7);
  fetch.mockResolvedValueOnce(new Response(token));
  const page = await tab();
  await vi.waitFor(() => expect(page.getRegistrySnapshot()?.version).toBe(7));
  const signedCopy = localStorage.getItem(key);
  vi.setSystemTime(now + hour);
  fetch.mockResolvedValueOnce(new Response(token));
  await page.refresh();
  expect(page.getLastRegistryCheck(page.getRegistrySnapshot())).toBe(now + hour);
  expect(localStorage.getItem(key)).toBe(signedCopy);
  vi.setSystemTime(now + 2 * hour);
  fetch.mockRejectedValueOnce(Error("offline"));
  await page.refresh();
  expect(page.getLastRegistryCheck(page.getRegistrySnapshot())).toBe(now + hour);
  expect(page.freshness(page.getRegistrySnapshot())).toBe("stale");
  vi.setSystemTime(now + 4 * hour);
  expect(page.freshness(page.getRegistrySnapshot())).toBe("expired");
});

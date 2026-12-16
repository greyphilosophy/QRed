import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { mirrorKey, publishAudience } from "../src/registry/statusSources.js";
import mirrors from "../src/registry/statusMirrors.json" with { type: "json" };
import { fingerprint } from "../src/registry/transport.js";
import { statusMirror } from "./statusMirror.js";
import worker from "./index.js";

const assetFetch = vi.fn(() => Promise.resolve(new Response("asset")));

function env(overrides = {}) {
  return {
    ASSETS: { fetch: assetFetch },
    ...overrides,
  };
}

describe("frontend worker public-key API", () => {
  it("serves only the public demo key without exposing a private key", async () => {
    const response = await worker.fetch(
      new Request("https://qred.org/api/keys/default"),
      env()
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual(
      expect.objectContaining({
        public_key: expect.any(String),
        key_id: expect.any(String),
        source: "static-demo",
      })
    );
    expect(body.private_key).toBeUndefined();
  });

  it("derives a key ID for Worker-provided public keys when one is not configured", async () => {
    const response = await worker.fetch(
      new Request("https://qred.org/api/keys/default"),
      env({
        QRED_DEFAULT_PUBLIC_KEY: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=",
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      public_key: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=",
      key_id: "da522162396ab2d0",
      source: "worker-environment",
    });
  });

  it("returns /api/keys/demo identically to /api/keys/default", async () => {
    const resp1 = await worker.fetch(
      new Request("https://qred.org/api/keys/default"),
      env()
    );
    const resp2 = await worker.fetch(
      new Request("https://qred.org/api/keys/demo"),
      env()
    );

    const body1 = await resp1.json();
    const body2 = await resp2.json();

    expect(body1).toEqual(body2);
  });

  it("delegates all non-API routes to static assets", async () => {
    const response = await worker.fetch(
      new Request("https://qred.org/verifier"),
      env()
    );

    expect(assetFetch).toHaveBeenCalledTimes(1);
  });
});

it("retires the public registry endpoint without reading an asset", async () => {
  const fetch = vi.fn();
  const req = new Request("https://qred.org/api/registry/freshness", { headers: { "X-QRed-Nonce": "ab".repeat(32) } });
  expect((await worker.fetch(req, env({ ASSETS: { fetch } }))).status).toBe(410);
  expect(fetch).not.toHaveBeenCalled();
});

describe("registry freshness", () => {
  let operator;
  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("../src/registry/config.js", () => ({ registryConfig: { authority: "example" } }));
    operator = (await import("./index.js")).default;
  });
  afterEach(() => {
    vi.doUnmock("../src/registry/config.js");
    vi.resetModules();
  });
  const url = "https://qred.org/api/registry/freshness";
  const nonce = "ab".repeat(32);
  const headers = { "X-QRed-Nonce": nonce };

  it("binds the challenge to the deployment's fixed public asset and ignores caller metadata", async () => {
    const fetch = vi.fn(async () => new Response("abc"));
    const start = Date.now();
    const response = await operator.fetch(new Request(url, {
      headers: { ...headers, Cookie: "example", Authorization: "example", Range: "bytes=1-2" },
    }), env({ ASSETS: { fetch } }));
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({ nonce, checkedAt: expect.any(Number),
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" });
    expect(body.checkedAt).toBeGreaterThanOrEqual(start);
    expect(body.checkedAt).toBeLessThanOrEqual(Date.now());
    const [[asset]] = fetch.mock.calls;
    expect(asset.url).toBe("https://qred.org/registry/issuers.jws");
    expect([...asset.headers]).toEqual([]);
  });

  it("refuses caller-selected paths, nonces outside the profile, bodies and missing assets", async () => {
    const fetch = vi.fn(async () => new Response("missing", { status: 404 }));
    for (const request of [new Request(url), new Request(url + "?path=other", { headers }),
      new Request(url, { method: "POST", headers, body: "input" }),
      new Request(url, { headers: { "X-QRed-Nonce": nonce + "1" } })]) {
      expect((await operator.fetch(request, env({ ASSETS: { fetch } }))).status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect((await operator.fetch(new Request(url, { headers }), env({ ASSETS: { fetch } }))).status).toBe(503);
  });
});

describe("temporary public status lists", () => {
  const source = mirrors.find(item => item.publish);
  const url = "https://qred.org" + source.path;
  const bytes = new TextEncoder().encode(' { "example": true }\n');
  const now = Date.now();
  const issued = now - 5000, expires = now + 300000;
  const ref = "refs/heads/main";
  const repository = "greyphilosophy/QRed";
  const claims = { repository, repository_id: "1273936745", ref, event_name: "schedule",
    runner_environment: "github-hosted", workflow_ref: repository + "/.github/workflows/status-lists.yml@" + ref };
  const pair = generateKeyPair("RS256");
  let store, entry;

  beforeEach(() => {
    entry = { value: null, metadata: null };
    store = {
      getWithMetadata: vi.fn(async () => entry),
      put: vi.fn(async (_, value, { metadata }) => { entry = { value, metadata }; }),
    };
  });

  async function upload(overrides = {}, body = bytes, time = issued, expiration = expires) {
    const { privateKey, publicKey } = await pair;
    const aud = publishAudience(await mirrorKey(source), await fingerprint(bytes), time, expires);
    const token = await new SignJWT({ ...claims, aud, ...overrides })
      .setProtectedHeader({ alg: "RS256" }).setIssuer("https://token.actions.githubusercontent.com")
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    const request = new Request(url, { method: "PUT", headers: { Authorization: "Bearer " + token,
      "X-QRed-Issued": String(time), "X-QRed-Expires": String(expiration) }, body });
    return statusMirror(request, { STATUS_LISTS: store }, publicKey);
  }

  it("preserves the publisher's bytes and stops serving an expired replica even before KV deletes it", async () => {
    const read = () => worker.fetch(new Request(url), env({ STATUS_LISTS: store }));
    expect((await read()).status).toBe(204);
    expect((await upload()).status).toBe(204);
    expect(store.put).toHaveBeenCalledWith(await mirrorKey(source), bytes, expect.objectContaining({
      expiration: Math.floor(expires / 1000) }));
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect((await upload({}, bytes, issued - 1)).status).toBe(409);
    entry.metadata.digest = "conflict";
    expect((await upload()).status).toBe(409);
    expect((await read()).status).toBe(503);
    entry.metadata.expires = Date.now();
    expect((await read()).status).toBe(204);
    expect(store.put).toHaveBeenCalledTimes(1);
  });

  it("binds the list, body and timestamps to one trusted main workflow", async () => {
    for (const claims of [{ ref: "refs/heads/dev" }, { event_name: "pull_request_target" },
      { repository_id: "1" }, { repository: "fork/QRed" }, { workflow_ref: "other" }, { aud: "wrong" },
      { runner_environment: "self-hosted" }]) expect((await upload(claims)).status).toBe(403);
    expect((await upload({}, "different bytes")).status).toBe(403);
    expect((await upload({}, bytes, issued, expires + 1)).status).toBe(403);
    expect((await upload({}, bytes, issued - 86400000)).status).toBe(403);
    expect((await upload({}, new Uint8Array(262145))).status).toBe(403);
    expect(store.getWithMetadata).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
  });

  it("never forwards unknown lists, queries or unauthenticated writes", async () => {
    for (const [request, status] of [[new Request(url + "?index=9"), 404], [new Request(url + ".json"), 404],
      [new Request(url, { method: "POST" }), 405], [new Request(url, { method: "PUT", body: bytes }), 403],
      [new Request(url), 503]]) {
      expect((await worker.fetch(request, env())).status).toBe(status);
    }
  });
});

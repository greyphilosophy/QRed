import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { createRemoteJWKSet, jwtVerify } from "jose";
import { fingerprint, readBounded } from "../src/registry/transport.js";
import { listLimit, mirrorKey, mirrorOrigin, publishAudience, validPath } from "../src/registry/statusSources.js";
import mirrors from "../src/registry/statusMirrors.json" with { type: "json" };

const issuer = "https://token.actions.githubusercontent.com";
const githubKeys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"));
const repo = "greyphilosophy/QRed";
const ref = "refs/heads/main";
const workflow = repo + "/.github/workflows/status-lists.yml@" + ref;
const sources = mirrors.filter(source => source.publish && validPath(source.path));

function result(status, body = null, updated) {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "X-QRed-Mirror": "1" };
  if (updated) headers["X-QRed-Updated"] = String(updated);
  return new Response(body, { status, headers });
}

async function authorize(request, key, keys) {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization"))?.[1];
  if (!token || token.length > 16384) return;
  const { payload } = await jwtVerify(token, keys, {
    issuer, algorithms: ["RS256"], requiredClaims: ["exp", "aud"], maxTokenAge: "5m",
  });
  if (payload.repository !== repo || payload.repository_id !== "1273936745" ||
      payload.workflow_ref !== workflow || payload.ref !== ref ||
      payload.runner_environment !== "github-hosted" ||
      !["schedule", "workflow_dispatch", "push"].includes(payload.event_name)) return;
  const issued = Number(request.headers.get("X-QRed-Issued"));
  const expires = Number(request.headers.get("X-QRed-Expires"));
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) ||
      issued > Date.now() || expires > issued + 86400000 || expires <= Date.now() + 61000) return;
  const bytes = await readBounded(new Response(request.body, { headers: request.headers }), listLimit);
  const digest = await fingerprint(bytes);
  if (!bytes.length || payload.aud !== publishAudience(key, digest, issued, expires)) return;
  return { bytes, issued, expires, digest };
}

export async function statusMirror(request, env, keys = githubKeys) {
  const url = new URL(request.url);
  const source = sources.find(item => item.path === url.pathname);
  if (url.search) return result(404);
  if (!source) {
    if (request.method === "GET" && mirrors.some(item => !item.publish && item.path === url.pathname)) {
      return env.ASSETS.fetch(request);
    }
    return result(404);
  }
  if (!["GET", "PUT"].includes(request.method)) return result(405);
  const key = await mirrorKey(source);
  try {
    const store = env.STATUS_LISTS;
    if (request.method === "GET") {
      const { value, metadata } = await store.getWithMetadata(key, "arrayBuffer");
      if (!value || !(metadata?.expires > Date.now())) return result(204);
      if (value.byteLength > listLimit || await fingerprint(value) !== metadata.digest) return result(503);
      return result(200, value, metadata.updated);
    }
    if (url.origin !== mirrorOrigin) return result(403);
    const upload = await authorize(request, key, keys).catch(() => null);
    if (!upload) return result(403);
    const { bytes, issued, expires, digest } = upload;
    const { metadata } = await store.getWithMetadata(key, "arrayBuffer");
    if (metadata && (metadata.issued > issued ||
      (metadata.issued === issued && metadata.digest !== digest))) return result(409);
    await store.put(key, bytes, { expiration: Math.floor(expires / 1000),
      metadata: { issued, expires, digest, updated: Date.now() } });
    return result(204);
  } catch {
    return result(503);
  }
}

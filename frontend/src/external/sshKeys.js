import { bytesEqual, decodeBase64Url, utf8 } from "../byteCodec.js";
import { ED25519 } from "../signatureProfile.js";
import { decodeSigningKey, signingKeyAlgorithm } from "../signingKeys.js";
import { ed25519 } from "./assertionKeys.js";
import { ACCOUNT_PAGE_SIZE } from "./providers.js";

// RFC 8709 encodes two length-prefixed strings, the algorithm and the 32-byte point.
const prefix = Uint8Array.of(0, 0, 0, 11, ...utf8.encode("ssh-ed25519"), 0, 0, 0, 32);

function check(value) {
  if (!value) throw Error("Invalid SSH signing key");
}

export function sshPublicKey(publicKey) {
  check(signingKeyAlgorithm(publicKey) === ED25519);
  const point = decodeSigningKey(publicKey, "public");
  ed25519(point);
  return "ssh-ed25519 " + btoa(String.fromCharCode(...prefix, ...point));
}

function readKey(line) {
  const match = /^([\w@.-]+)[ \t]+([A-Za-z0-9+/]+={0,2})(?:[ \t][^\r\n\0]*)?$/.exec(line);
  check(match);
  const [, type, encoded] = match;
  if (type !== "ssh-ed25519") return null;
  check(encoded.length === 68 && !encoded.includes("="));
  const bytes = decodeBase64Url(encoded);
  check(bytesEqual(prefix, bytes.subarray(0, prefix.length)));
  return ed25519(bytes.subarray(prefix.length));
}

function active(entry, provider) {
  if (entry.revoked_at != null || (entry.revoked != null && entry.revoked !== false)) return false;
  if ((provider === "GitLab" || entry.usage_type !== undefined) &&
      !["signing", "auth_and_signing"].includes(entry.usage_type)) return false;
  const expiry = entry.expires_at;
  if (expiry == null) return true;
  if (typeof expiry !== "string" ||
      !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(expiry)) return false;
  const day = expiry.slice(0, 10);
  return Date.parse(expiry) > Date.now() && new Date(day).toISOString().startsWith(day);
}

export function accountKeys({ provider, accountId }, body) {
  check(["GitHub", "GitLab"].includes(provider) && Array.isArray(body) && body.length < ACCOUNT_PAGE_SIZE);
  const ids = new Set(), keys = [];
  for (const entry of body) {
    check(Number.isSafeInteger(entry?.id) && entry.id > 0 && !ids.has(entry.id) && typeof entry.key === "string");
    ids.add(entry.id);
    if (!active(entry, provider)) continue;
    const key = readKey(entry.key);
    if (key) keys.push({ id: accountId + "#" + entry.id, ...key });
  }
  return keys;
}

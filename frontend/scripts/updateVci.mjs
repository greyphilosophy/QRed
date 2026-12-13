import { createHash, createPublicKey, verify, X509Certificate } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseJson } from "../src/parseJson.js";
import { MAX_BYTES, readBounded } from "../src/registry/transport.js";

const directory = join(import.meta.dirname, "../src/registry/vci");
const upstream = "https://raw.githubusercontent.com/the-commons-project/vci-directory/main/";
const certHash = "871db6ae8fa73e2135011694b3d3f897dbfe130e66467bc761c300b5843246ba";
const maxAge = 7 * 86_400_000;
const maxSignature = 160;
const digest = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);

function check(ok, issue) {
  if (!ok) throw Error("VCI " + issue);
}

function fields(value, required, optional = []) {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    required.every(k => Object.hasOwn(value, k)) &&
    Object.keys(value).every(k => required.includes(k) || optional.includes(k)), "unexpected fields");
}

function timestamp(value) {
  check(typeof value === "string" && value.length === 20 &&
    new Date(value).toISOString() === value.slice(0, -1) + ".000Z", "invalid time");
  return Date.parse(value);
}

function requireFresh(time, checkedAt) {
  const age = checkedAt.getTime() - timestamp(time);
  check(age >= 0 && age <= maxAge, "stale or future download");
}

function boundedText(value, max) {
  return typeof value === "string" && value.length <= max && value.trim() && !/\p{C}/u.test(value);
}

function validateKey(key, archived) {
  fields(key, ["alg", "kty", "crv", "kid", "use", "x", "y"],
    ["x5c", "crlVersion", "ctr", "date", "keyId", "keySize", "hasPrivateKey"]);
  const { alg, kty, crv, kid, use, x, y } = key;
  check(alg === "ES256" && kty === "EC" && crv === "P-256" && use === "sig" &&
    [undefined, false].includes(key.hasPrivateKey) && [undefined, 256].includes(key.keySize) &&
    [undefined, kid].includes(key.keyId), "invalid signing key");
  for (const coordinate of [x, y]) {
    check(typeof coordinate === "string" && (coordinate.length === 43 || (archived && coordinate.length === 42)) &&
      Buffer.from(coordinate, "base64url").toString("base64url") === coordinate, "invalid coordinate");
  }
  check(kid === digest(JSON.stringify({ crv, kty, x, y }), "base64url"), "key thumbprint mismatch");
  createPublicKey({ key: { crv, kty, x, y }, format: "jwk" });
  if (key.x5c !== undefined) {
    check(Array.isArray(key.x5c) && key.x5c.length <= 8 && key.x5c.every(cert =>
      boundedText(cert, 16384) && /^[a-zA-Z0-9+/]+={0,2}$/.test(cert)), "invalid certificate chain");
  }
  for (const field of ["date", "ctr"]) {
    if (key[field] !== undefined) check(Number.isSafeInteger(key[field]) && key[field] >= 0, "invalid key metadata");
  }
}

function validateKeys({ keys, crls = [] }, archived) {
  check(Array.isArray(keys) && keys.length <= 64 && Array.isArray(crls) && crls.length <= keys.length,
    "invalid key or revocation list count");
  const ids = new Set(), counters = new Map();
  for (const key of keys) {
    validateKey(key, archived);
    check(!ids.has(key.kid), "duplicate key");
    ids.add(key.kid);
    if (key.crlVersion !== undefined) counters.set(key.kid, key.crlVersion);
  }
  for (const list of crls) {
    fields(list, ["kid", "method", "ctr", "rids"]);
    const { kid, method, ctr, rids } = list;
    check(method === "rid" && (typeof ctr === "number" || typeof ctr === "string") &&
      /^(?:0|[1-9]\d{0,14})$/.test(ctr) && counters.get(kid) === ctr, "invalid revocation list version");
    counters.delete(kid);
    check(Array.isArray(rids) && rids.length <= 32768 && rids.every(id =>
      typeof id === "string" && /^[\w-]{1,128}(?:\.\d{1,15})?$/.test(id)), "invalid revocation data");
  }
  check(!counters.size, "missing revocation list");
}

export function validateDirectory(data) {
  fields(data, ["directory", "time", "issuerInfo"]);
  const { time, issuerInfo } = data;
  const issued = timestamp(time);
  check(data.directory === upstream + "vci-issuers.json" && Array.isArray(issuerInfo) &&
    issuerInfo.length > 0 && issuerInfo.length <= 2048, "invalid directory");
  const seen = new Set();
  let currentKeys = 0;
  for (const row of issuerInfo) {
    fields(row, ["issuer", "lastRetrieved", "keys"], ["crls"]);
    fields(row.issuer, ["iss", "name"], ["website", "canonical_iss"]);
    const { iss, name, website, canonical_iss } = row.issuer;
    check(boundedText(iss, 512) && /^https:\/\/[\w.-]+(?:\/[\w+.%~/-]+)?$/.test(iss) &&
      !iss.endsWith("/") && new URL(iss).hostname.includes(".") && !seen.has(iss), "invalid or duplicate issuer");
    seen.add(iss);
    check(boundedText(name, 256) && (website === undefined || boundedText(website, 2048)) &&
      (canonical_iss === undefined || boundedText(canonical_iss, 512)), "invalid issuer metadata");
    check(timestamp(row.lastRetrieved) <= issued, "future issuer lookup");
    validateKeys(row, row.lastRetrieved !== time);
    if (row.lastRetrieved === time) currentKeys += row.keys.length;
  }
  check(currentKeys > 0, "no current issuer keys");
}

function authenticate({ bytes, signature, certificate }) {
  check(bytes.length <= MAX_BYTES && signature.length <= maxSignature, "oversized snapshot");
  check(digest(certificate) === certHash, "signing certificate pin mismatch");
  const signer = new X509Certificate(certificate);
  check(verify("sha512", bytes, signer.publicKey, signature), "signature mismatch");
  const data = parseJson(bytes);
  validateDirectory(data);
  const issued = timestamp(data.time);
  check(issued >= signer.validFromDate && issued <= signer.validToDate, "outside certificate validity");
  return { time: data.time, issuerInfo: data.issuerInfo, sha256: digest(bytes) };
}

export function readSnapshot() {
  const read = file => readFileSync(join(directory, file));
  return { bytes: read("vci_snapshot.json"), signature: read("vci_snapshot.sig"),
    certificate: read("vci_snapshot.crt"), release: parseJson(read("release.json")) };
}

export function checkSnapshot(snapshot) {
  const verified = authenticate(snapshot);
  const { release } = snapshot;
  fields(release, ["publishedAt", "checkedAt", "sha256"]);
  check(release.sha256 === verified.sha256 && release.publishedAt === verified.time &&
    typeof release.checkedAt === "string" && new Date(release.checkedAt).toISOString() === release.checkedAt,
    "invalid release metadata");
  requireFresh(verified.time, new Date(release.checkedAt));
  return verified;
}

export function isNewer(previous, next, now) {
  requireFresh(next.time, now);
  if (next.time === previous.time) {
    check(next.sha256 === previous.sha256, "changed snapshot for the same time");
    return false;
  }
  check(next.time > previous.time, "snapshot rollback");
  const prior = new Map(previous.issuerInfo.map(row => [row.issuer.iss, row.lastRetrieved]));
  for (const row of next.issuerInfo) {
    check(row.lastRetrieved >= (prior.get(row.issuer.iss) ?? ""), "issuer rollback");
  }
  return true;
}

export async function update(current, fetcher = fetch, now = new Date()) {
  const previous = checkSnapshot(current);
  const get = async (name, limit) => readBounded(await fetcher(upstream + "logs/vci_snapshot." + name, {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(20_000),
  }), limit);
  const [bytes, signature] = await Promise.all([get("json", MAX_BYTES), get("sig", maxSignature)]);
  const files = { bytes, signature, certificate: current.certificate };
  const next = authenticate(files);
  if (!isNewer(previous, next, now)) return null;
  return { ...files, release: { publishedAt: next.time, checkedAt: now.toISOString(), sha256: next.sha256 } };
}

function save({ bytes, signature, release }) {
  const stage = mkdtempSync(join(directory, ".update-"));
  const replaced = [];
  try {
    for (const [name, data] of [
      ["vci_snapshot.json", bytes], ["vci_snapshot.sig", signature], ["release.json", JSON.stringify(release, null, 2) + "\n"],
    ]) {
      const dest = join(directory, name), temp = join(stage, name), backup = temp + ".bak";
      writeFileSync(temp, data);
      copyFileSync(dest, backup);
      renameSync(temp, dest);
      replaced.push([backup, dest]);
    }
  } catch (error) {
    for (const [backup, dest] of replaced.reverse()) renameSync(backup, dest);
    throw error;
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "--check";
  check(process.argv.length <= 3 && ["--check", "--update"].includes(mode), "expected --check or --update");
  if (mode === "--update") {
    const next = await update(readSnapshot());
    if (next) save(next);
  }
  console.log("Verified VCI snapshot", checkSnapshot(readSnapshot()).time);
}

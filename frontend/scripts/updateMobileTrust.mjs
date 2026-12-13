import { createHash, verify, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { strictUtf8 } from "../src/byteCodec.js";
import { readBounded } from "../src/registry/transport.js";

const directory = join(import.meta.dirname, "../src/registry/universal-verify");
const registry = "https://registry.npmjs.org/";
const name = "@universal-verify/trust-list";
const maxDownload = 512 * 1024;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const licenseDigest = "3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04";
// npm ECDSA P-256 signing key from https://registry.npmjs.org/-/npm/v1/keys
const keyid = "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U";
const key = Buffer.from("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==", "base64");

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function parse(bytes) {
  const text = strictUtf8.decode(bytes);
  const value = JSON.parse(text);
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.startsWith('"') ? token : "");
  check(compact === JSON.stringify(value), "Noncanonical JSON or duplicate fields");
  return value;
}

function patch(version) {
  check(typeof version === "string" && /^0\.2\.(0|[1-9]\d{0,7})$/.test(version), "Unsupported release line");
  return Number(version.slice(4));
}

function timestamp(iso) {
  check(typeof iso === "string" && iso.length === 24 && new Date(iso).toISOString() === iso, "Invalid date");
  return Date.parse(iso);
}

function fields(value, expected) {
  check(Object.keys(value).length === expected.length && expected.every(k => Object.hasOwn(value, k)), "Unexpected fields");
}

function validateList(list) {
  check(list.length <= 256 * 1024, "Oversized trust list");
  const entries = parse(list);
  const ids = new Set(), certificates = new Set();
  check(Array.isArray(entries) && entries.length > 0 && entries.length <= 64, "Invalid issuer count");
  for (const entry of entries) {
    fields(entry, ["certificates", "entity_type", "issuer_id", "name"]);
    const { issuer_id: id, entity_type: type, name, certificates: certs } = entry;
    check(typeof id === "string" && /^x509_aki:[A-Za-z0-9_-]{27}$/.test(id) && !ids.has(id), "Invalid issuer ID");
    ids.add(id);
    check(["commercial", "government"].includes(type) && typeof name === "string" && name.trim() &&
      name.length <= 128 && !/\p{C}/u.test(name), "Invalid issuer");
    check(Array.isArray(certs) && certs.length === 1, "Invalid certificate count");
    const [cert] = certs;
    fields(cert, ["data", "format", "source"]);
    const { data, format, source } = cert;
    check(typeof source === "string" && source.length <= 512 && (source === "DOT.MobileID@iowadot.us" ||
      /^https?:\/\/(?:[a-z0-9.-]+\.gov|www\.apple\.com|www\.j-lis\.go\.jp)\/[!-~]*$/.test(source)), "Unreviewed source");
    check(format === "pem" && typeof data === "string" && data.length <= 16 * 1024, "Invalid PEM");
    const x509 = new X509Certificate(data);
    check(x509.ca && data.replace(/\r?\n/g, "") === "-----BEGIN CERTIFICATE-----" +
      x509.raw.toString("base64") + "-----END CERTIFICATE-----", "Invalid CA certificate");
    check(!certificates.has(x509.fingerprint256), "Duplicate certificate");
    certificates.add(x509.fingerprint256);
  }
}

export function readSnapshot() {
  const read = file => readFileSync(join(directory, file));
  return { list: read("trust-list.json"), license: read("LICENSE.txt"), release: parse(read("release.json")) };
}

export function checkSnapshot({ list, license, release }) {
  fields(release, ["checkedAt", "integrity", "publishedAt", "sha256", "version"]);
  patch(release.version);
  check(timestamp(release.publishedAt) <= timestamp(release.checkedAt), "Inconsistent dates");
  check(typeof release.integrity === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/.test(release.integrity), "Invalid integrity");
  check(digest(license) === licenseDigest, "Unreviewed license");
  check(digest(list) === release.sha256, "Invalid trust list digest");
  validateList(list);
}

export function isNewer(previous, next) {
  const change = patch(next.version) - patch(previous.version);
  if (change === 0) {
    check(["integrity", "sha256", "publishedAt"].every(k => next[k] === previous[k]), "Changed published release");
    return false;
  }
  check(change > 0 && next.publishedAt > previous.publishedAt && next.integrity !== previous.integrity, "Release rollback or reuse");
  return true;
}

function validateManifest(manifest, version) {
  check(manifest.name === name && manifest.version === version && manifest.license === "MPL-2.0", "Unexpected package");
}

// npm packs regular files into 512-byte-aligned ustar records. Read data in memory.
function unpack(bytes) {
  const tar = gunzipSync(bytes, { maxOutputLength: 1024 * 1024 });
  const files = new Map();
  let offset = 0;
  while (tar[offset]) {
    const header = tar.subarray(offset, offset + 512);
    const path = header.toString("latin1", 0, 100).replace(/\0+$/, "");
    check(/^package\/[\w./-]+$/.test(path) && !path.includes("..") && !files.has(path), "Invalid tar path");
    check(header[156] === 48 && header.toString("latin1", 257, 263) === "ustar\0" &&
      !header.subarray(345, 500).some(Boolean), "Unsupported tar entry");
    const octal = (start, end) => {
      const value = header.toString("latin1", start, end);
      check(/^[0-7]+[ \0]*$/.test(value), "Invalid tar number");
      return parseInt(value, 8);
    };
    const sum = header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0);
    check(sum === octal(148, 156), "Invalid tar checksum");
    const size = octal(124, 136);
    offset += 512;
    files.set(path, tar.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  check(tar.length % 512 === 0 && tar.length >= offset + 1024 && !tar.subarray(offset).some(Boolean), "Invalid tar ending");
  return files;
}

export function readArchive(bytes, release) {
  check(bytes.length <= maxDownload && "sha512-" + createHash("sha512").update(bytes).digest("base64") === release.integrity,
    "Invalid archive integrity");
  const files = unpack(bytes);
  validateManifest(parse(files.get("package/package.json")), release.version);
  const list = files.get("package/trust-list.json"), license = files.get("package/LICENSE");
  const next = { list, license, release: { ...release, sha256: digest(list) } };
  checkSnapshot(next);
  return next;
}

export async function update(current, fetcher = fetch) {
  checkSnapshot(current);
  const get = async url => readBounded(await fetcher(url, {
    signal: AbortSignal.timeout(20_000), redirect: "error", credentials: "omit",
  }), maxDownload);
  const metadata = parse(await get(registry + "@universal-verify%2ftrust-list"));
  const version = metadata["dist-tags"].latest;
  patch(version);
  const manifest = metadata.versions[version];
  validateManifest(manifest, version);
  const { integrity, signatures, tarball } = manifest.dist;
  check(metadata.name === name && tarball === registry + name + "/-/trust-list-" + version + ".tgz", "Unexpected npm source");
  const signed = Buffer.from(name + "@" + version + ":" + integrity);
  check(Array.isArray(signatures) && signatures.length <= 8 && signatures.some(s => s.keyid === keyid &&
    typeof s.sig === "string" && s.sig.length <= 100 && Buffer.from(s.sig, "base64").toString("base64") === s.sig &&
    verify("sha256", signed, { key, format: "der", type: "spki" }, Buffer.from(s.sig, "base64"))), "Invalid npm signature");
  const next = readArchive(await get(tarball), {
    version, integrity, publishedAt: metadata.time[version], checkedAt: new Date().toISOString(),
  });
  return isNewer(current.release, next.release) ? next : null;
}

function save(current, next) {
  const stage = mkdtempSync(join(directory, ".update-"));
  const list = join(directory, "trust-list.json");
  try {
    writeFileSync(join(stage, "previous"), current.list);
    writeFileSync(join(stage, "list"), next.list);
    writeFileSync(join(stage, "release"), JSON.stringify(next.release, null, 2) + "\n");
    renameSync(join(stage, "list"), list);
    try { renameSync(join(stage, "release"), join(directory, "release.json")); }
    catch (error) { renameSync(join(stage, "previous"), list); throw error; }
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "--check";
  check(process.argv.length <= 3 && ["--check", "--update"].includes(mode), "Expected --check or --update");
  const current = readSnapshot();
  checkSnapshot(current);
  const next = mode === "--update" && await update(current);
  if (next) save(current, next);
  console.log(name, next ? next.release.version + " updated" : current.release.version + " verified");
}

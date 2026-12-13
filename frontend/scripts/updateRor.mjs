import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strictUtf8 } from "../src/byteCodec.js";
import { parseJson } from "../src/parseJson.js";
import { domainName } from "../src/registry/identifiers.js";
import { readBounded } from "../src/registry/transport.js";

const directory = join(import.meta.dirname, "../src/registry/ror");
const records = "https://zenodo.org/api/records/";
const concept = "6347574";
const maxArchive = 64 * 1024 * 1024;
const maxList = 8 * 1024 * 1024;
const digest = (bytes, algorithm = "sha256") => createHash(algorithm).update(bytes).digest("hex");

function check(ok, reason) {
  if (!ok) throw new Error("Invalid ROR " + reason);
}

function validateId(id) {
  check(typeof id === "string" && /^0[0-9a-hjkmnp-tv-z]{6}[0-9]{2}$/.test(id), "identifier");
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  let number = 0;
  for (const c of id.slice(1, 7)) number = number * 32 + alphabet.indexOf(c);
  check(98 - (number * 100 % 97) === Number(id.slice(-2)), "identifier checksum");
}

function validateName(name) {
  check(typeof name === "string" && name.length > 0 && name.length <= 256 &&
    name.trim() === name && !/[\p{C}<>\u2028\u2029]/u.test(name), "organization name");
}

export function domainsFromArchive(bytes, filename) {
  check(bytes.length <= maxArchive, "ZIP size");
  const rows = execFileSync("python3", ["-I", join(import.meta.dirname, "extractRor.py"), filename], {
    input: bytes, timeout: 45_000, maxBuffer: 16 * 1024 * 1024, stdio: "pipe",
  });
  const entries = new Map(), ids = new Set();
  for (const [url, domains, name] of JSON.parse(strictUtf8.decode(rows))) {
    const id = url.slice("https://ror.org/".length);
    validateId(id);
    validateName(name);
    check(url === "https://ror.org/" + id && !ids.has(id), "identifier");
    ids.add(id);
    for (const value of domains.split(";")) {
      const domain = value.toLowerCase();
      check(domainName(domain) && /^[\x21-\x7e]+$/.test(value), "domain");
      entries.set(domain, entries.has(domain) ? null : [name, id]);
    }
  }
  return Object.fromEntries([...entries].filter(([, value]) => value));
}

function encode(entries) {
  const keys = Object.keys(entries).sort();
  check(keys.length >= 30000 && keys.length <= 100000, "directory size");
  return Buffer.from("{\n" + keys.map(domain => {
    const record = entries[domain];
    check(domainName(domain) && Array.isArray(record) && record.length === 2, "domain record");
    validateName(record[0]);
    validateId(record[1]);
    return JSON.stringify(domain) + ":" + JSON.stringify(record);
  }).join(",\n") + "\n}\n");
}

function validateRelease({ version, record, publishedAt, checkedAt, sourceMd5 }) {
  check(typeof record === "string" && /^[1-9][0-9]{6,11}$/.test(record) &&
    typeof version === "string" && /^2\.(0|[1-9][0-9]{0,4})$/.test(version), "release");
  check(typeof sourceMd5 === "string" && /^[0-9a-f]{32}$/.test(sourceMd5), "Zenodo checksum");
  check(new Date(publishedAt).toISOString() === publishedAt && publishedAt.endsWith("T00:00:00.000Z") &&
    new Date(checkedAt).toISOString() === checkedAt && publishedAt <= checkedAt, "release dates");
}

export function readSnapshot() {
  return { domains: readFileSync(join(directory, "domains.json")),
    release: parseJson(readFileSync(join(directory, "release.json"))) };
}

export function checkSnapshot({ domains, release }) {
  check(Object.keys(release).sort().join(",") === "checkedAt,publishedAt,record,sha256,sourceMd5,sourceSha256,version",
    "release fields");
  validateRelease(release);
  check(typeof release.sourceSha256 === "string" && /^[0-9a-f]{64}$/.test(release.sourceSha256) &&
    domains.length <= maxList && digest(domains) === release.sha256, "directory digest");
  check(encode(JSON.parse(strictUtf8.decode(domains))).equals(domains), "directory encoding");
}

const headers = { "User-Agent": "QRed-ROR-Snapshot/1.0 (https://qred.org)" };
const options = (redirect, timeoutMs) => ({
  headers, credentials: "omit", redirect, signal: AbortSignal.timeout(timeoutMs),
});

async function latestRecord(fetcher) {
  const response = await fetcher(records + concept, options("manual", 20000));
  await response.body?.cancel();
  const location = response.headers.get("location");
  check([301, 302].includes(response.status) && location, "concept redirect");
  const resolved = new URL(location, records);
  const record = resolved.pathname.split("/").at(-1);
  check(/^[1-9][0-9]{6,11}$/.test(record) && resolved.href === records + record, "record address");
  return record;
}

export async function update(current, fetcher = fetch) {
  if (current) checkSnapshot(current);
  const record = await latestRecord(fetcher);
  const url = records + record;
  const data = parseJson(await readBounded(await fetcher(url, options("error", 20000)), 256 * 1024));
  check(data.conceptrecid === concept && data.id === Number(record) && data.doi === "10.5281/zenodo." + record &&
    data.status === "published" && data.metadata.access_right === "open" && data.metadata.license.id === "cc-zero" &&
    Array.isArray(data.files) && data.files.length === 1, "Zenodo release");
  const [file] = data.files;
  const version = data.metadata.version.slice(1), date = data.metadata.publication_date;
  const release = { version, record, publishedAt: date + "T00:00:00.000Z",
    checkedAt: new Date().toISOString(), sourceMd5: file.checksum.slice(4) };
  validateRelease(release);
  const filename = "v" + version + "-" + date + "-ror-data";
  check(data.metadata.version === "v" + version && file.key === filename + ".zip" &&
    file.checksum === "md5:" + release.sourceMd5 && Number.isSafeInteger(file.size) &&
    file.size > 0 && file.size <= maxArchive, "Zenodo archive");
  const previous = current?.release;
  if (previous?.record === record) {
    check(["version", "publishedAt", "sourceMd5"].every(key => previous[key] === release[key]), "changed record");
    return null;
  }
  if (previous) check(Number(version.slice(2)) > Number(previous.version.slice(2)) &&
    release.publishedAt >= previous.publishedAt, "release rollback");
  const response = await fetcher(url + "/files/" + file.key + "/content", options("error", 180000));
  const bytes = await readBounded(response, file.size);
  check(bytes.length === file.size && digest(bytes, "md5") === release.sourceMd5, "archive checksum");
  const domains = encode(domainsFromArchive(bytes, filename));
  check(domains.length <= maxList, "directory size");
  return { domains, release: { ...release, sha256: digest(domains), sourceSha256: digest(bytes) } };
}

function save(current, next) {
  const stage = mkdtempSync(join(directory, ".update-"));
  const list = join(directory, "domains.json");
  try {
    writeFileSync(join(stage, "previous"), current.domains);
    writeFileSync(join(stage, "domains"), next.domains);
    writeFileSync(join(stage, "release"), JSON.stringify(next.release, null, 2) + "\n");
    renameSync(join(stage, "domains"), list);
    try { renameSync(join(stage, "release"), join(directory, "release.json")); }
    catch (error) { renameSync(join(stage, "previous"), list); throw error; }
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "--check";
  check(process.argv.length <= 3 && ["--check", "--update"].includes(mode), "Expected --check or --update");
  const current = readSnapshot();
  const next = mode === "--update" ? await update(current) : checkSnapshot(current);
  if (next) save(current, next);
  console.log("ROR directory", (next || current).release.version, next ? "updated" : "verified");
}

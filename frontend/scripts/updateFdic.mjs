import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeRegistrySnapshot } from "./updateRegistrySnapshot.mjs";
import { parseJson } from "../src/parseJson.js";
import { domainName } from "../src/registry/identifiers.js";
import { MAX_BYTES, readBounded } from "../src/registry/transport.js";

const directory = join(import.meta.dirname, "../src/registry/fdic");
const fields = "NAME,CERT,WEBADDR";
const limit = 10000;
export const source = "https://api.fdic.gov/banks/institutions?filters=ACTIVE%3A1&fields=" +
  encodeURIComponent(fields) + "&limit=" + limit + "&format=json";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function check(ok, reason) {
  if (!ok) throw new Error("Invalid FDIC " + reason);
}

function validateInstitution(name, id, seen) {
  check(typeof name === "string" && name.length > 0 && name.length <= 180 &&
    name.trim() === name && !/[\p{C}@<>\u2028\u2029]/u.test(name), "institution name");
  check(typeof id === "string" && /^[1-9]\d{0,5}$/.test(id), "certificate number");
  check(!seen.has(id), "duplicate certificate number");
  seen.add(id);
}

export function domainsFromInstitutions(rows) {
  const entries = new Map(), seen = new Set();
  for (const { data } of rows) {
    check(Object.keys(data).every(key => ["CERT", "ID", "NAME", "WEBADDR"].includes(key)), "record fields");
    const { NAME: name, CERT: cert, ID: id, WEBADDR: site = "" } = data;
    check(Number.isSafeInteger(cert) && id === String(cert), "institution identifier");
    validateInstitution(name, id, seen);
    check(typeof site === "string" && site.length <= 2048, "website");
    if (!/^[\x21-\x7e]+$/.test(site)) continue;
    const address = site.toLowerCase().replace(/^https?:\/\//, "");
    const host = address.split(/[/:?#]/, 1)[0];
    if (!domainName(host)) continue;
    const exact = address === host || address === host + "/";
    entries.set(host, exact && !entries.has(host) ? [name, id] : null);
  }
  return Object.fromEntries([...entries].filter(([, value]) => value));
}

function encode(domains) {
  const hosts = Object.keys(domains).sort(), seen = new Set();
  check(hosts.length >= 3000 && hosts.length <= limit, "directory size");
  return Buffer.from("{\n" + hosts.map(host => {
    const record = domains[host];
    check(domainName(host) && Array.isArray(record) && record.length === 2, "domain record");
    validateInstitution(record[0], record[1], seen);
    return JSON.stringify(host) + ":" + JSON.stringify(record);
  }).join(",\n") + "\n}\n");
}

function validateRelease({ index, publishedAt, checkedAt }) {
  check(typeof index === "string" && /^institutions_\d{14}$/.test(index), "index");
  check(new Date(publishedAt).toISOString() === publishedAt && new Date(checkedAt).toISOString() === checkedAt &&
    publishedAt <= checkedAt, "release dates");
}

export function readSnapshot() {
  return { domains: readFileSync(join(directory, "domains.json")),
    release: parseJson(readFileSync(join(directory, "release.json"))) };
}

export function checkSnapshot({ domains, release }) {
  check(Object.keys(release).sort().join(",") === "checkedAt,index,publishedAt,sha256,sourceSha256", "release fields");
  validateRelease(release);
  check(typeof release.sourceSha256 === "string" && /^[0-9a-f]{64}$/.test(release.sourceSha256) &&
    domains.length <= MAX_BYTES && digest(domains) === release.sha256, "directory digest");
  check(encode(parseJson(domains)).equals(domains), "directory encoding");
}

export async function update(current, fetcher = fetch) {
  if (current) checkSnapshot(current);
  const response = await fetcher(source, {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30000),
  });
  const bytes = await readBounded(response, MAX_BYTES);
  const { data, meta, totals } = parseJson(bytes);
  check(Array.isArray(data) && data.length <= limit && data.length === meta.total &&
    data.length === totals.count, "response count");
  const { parameters, index: { name: index, createTimestamp } } = meta;
  check(parameters.filters === "ACTIVE:1" && parameters.fields === fields && parameters.limit === String(limit),
    "query parameters");
  check(typeof createTimestamp === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(createTimestamp), "index date");
  const publishedAt = createTimestamp.replace("Z", ".000Z");
  const checkedAt = new Date().toISOString();
  validateRelease({ index, publishedAt, checkedAt });
  const domains = encode(domainsFromInstitutions(data));
  check(domains.length <= MAX_BYTES, "directory size");
  const release = { index, publishedAt, checkedAt, sha256: digest(domains), sourceSha256: digest(bytes) };
  const previous = current?.release;
  if (previous?.index === index) {
    check(publishedAt === previous.publishedAt && release.sha256 === previous.sha256, "changed index");
  } else if (previous) {
    check(index > previous.index && publishedAt > previous.publishedAt, "index rollback");
  }
  return release.sha256 === previous?.sha256 ? null : { domains, release };
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "--check";
  check(process.argv.length <= 3 && ["--check", "--update"].includes(mode), "option. Expected --check or --update");
  const current = readSnapshot();
  const next = mode === "--update" ? await update(current) : checkSnapshot(current);
  if (next) writeRegistrySnapshot(directory, { "domains.json": next.domains }, next.release);
  console.log("FDIC BankFind directory", (next || current).release.index, next ? "updated" : "verified");
}

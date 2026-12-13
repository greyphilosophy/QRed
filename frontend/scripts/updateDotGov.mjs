import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strictUtf8 } from "../src/byteCodec.js";
import { domainName } from "../src/registry/identifiers.js";
import { readBounded } from "../src/registry/transport.js";

const directory = join(import.meta.dirname, "../src/registry/dotgov");
const header = "Domain name,Domain type,Organization name,Suborganization name,City,State,Security contact email";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const maxBytes = 4 * 1024 * 1024;
const maxDomains = 40000;
const latest = "https://api.github.com/repos/cisagov/dotgov-data/commits?path=current-full.csv&per_page=1";

function check(ok, message = "Invalid CISA directory") {
  if (!ok) throw new Error(message);
}

function validate(domain, organization) {
  check(domainName(domain) && domain.endsWith(".gov") && domain.split(".").length === 2);
  check(typeof organization === "string" && organization.trim() === organization &&
    organization.length > 0 && organization.length <= 180 && !/[\p{C}@<>\u2028\u2029]/u.test(organization));
}

function fields(line) {
  check(line.length <= 4096);
  const values = [];
  const field = /(?:"((?:[^"]|"")*)"|([^",]*))(?:,|$)/y;
  for (let i = 0; i < 7; i++) {
    const match = field.exec(line);
    check(match && match[0].endsWith(",") === (i < 6));
    values.push(match[1]?.replaceAll('""', '"') ?? match[2]);
  }
  check(field.lastIndex === line.length);
  return values;
}

export function domainsFromCsv(bytes) {
  check(bytes.length <= maxBytes);
  const lines = strictUtf8.decode(bytes).split(/\r?\n/, maxDomains + 3);
  check(lines.shift() === header && lines.pop() === "" && lines.length > 0 && lines.length <= maxDomains);
  const domains = Object.create(null);
  for (const line of lines) {
    const [domain, , name] = fields(line);
    const organization = name.trim();
    validate(domain, organization);
    check(!Object.hasOwn(domains, domain), "Duplicate CISA domain");
    domains[domain] = organization;
  }
  return domains;
}

function encode(domains) {
  const entries = Object.keys(domains).sort();
  check(entries.length >= 10000 && entries.length <= maxDomains, "Unexpected CISA directory size");
  return Buffer.from("{\n" + entries.map(domain => {
    validate(domain, domains[domain]);
    return JSON.stringify(domain) + ":" + JSON.stringify(domains[domain]);
  }).join(",\n") + "\n}\n");
}

function timestamp(value) {
  check(typeof value === "string" && new Date(value).toISOString() === value);
  return Date.parse(value);
}

function checkRevision(commit, publishedAt, checkedAt) {
  check(typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit));
  check(timestamp(publishedAt) <= timestamp(checkedAt));
}

export function checkSnapshot({ domains, release }) {
  check(Object.keys(release).sort().join(",") === "checkedAt,commit,publishedAt,sha256,sourceSha256");
  checkRevision(release.commit, release.publishedAt, release.checkedAt);
  check(typeof release.sourceSha256 === "string" && /^[0-9a-f]{64}$/.test(release.sourceSha256));
  check(domains.length <= maxBytes && digest(domains) === release.sha256, "Invalid CISA directory digest");
  check(encode(JSON.parse(strictUtf8.decode(domains))).equals(domains));
}

export function readSnapshot() {
  return { domains: readFileSync(join(directory, "domains.json")),
    release: JSON.parse(readFileSync(join(directory, "release.json"), "utf8")) };
}

export async function update(current, fetcher = fetch) {
  if (current) checkSnapshot(current);
  const get = async (url, maximum) => readBounded(await fetcher(url, {
    redirect: "error", credentials: "omit", signal: AbortSignal.timeout(20000),
  }), maximum);
  const changes = JSON.parse(strictUtf8.decode(await get(latest, 128 * 1024)));
  check(Array.isArray(changes) && changes.length === 1);
  const { sha: commit, commit: { committer: { date } } } = changes[0];
  check(typeof date === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(date));
  const publishedAt = new Date(date).toISOString(), checkedAt = new Date().toISOString();
  checkRevision(commit, publishedAt, checkedAt);
  const previous = current?.release;
  const same = previous?.commit === commit;
  if (previous) check(same ? publishedAt === previous.publishedAt : publishedAt > previous.publishedAt,
    "Changed or older CISA revision");
  const csv = await get(`https://raw.githubusercontent.com/cisagov/dotgov-data/${commit}/current-full.csv`, maxBytes);
  const domains = encode(domainsFromCsv(csv));
  const release = { commit, publishedAt, checkedAt, sha256: digest(domains), sourceSha256: digest(csv) };
  if (same) check(release.sourceSha256 === previous.sourceSha256 && release.sha256 === previous.sha256,
    "Changed CISA commit contents");
  return release.sha256 === previous?.sha256 ? null : { domains, release };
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
  checkSnapshot(current);
  const next = mode === "--update" && await update(current);
  if (next) save(current, next);
  console.log("CISA .gov directory", (next || current).release.commit, next ? "updated" : "verified");
}

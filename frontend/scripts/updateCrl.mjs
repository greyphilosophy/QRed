import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeRegistrySnapshot } from "./updateRegistrySnapshot.mjs";
import { Enumerated, fromBER, Integer } from "asn1js";
import { Certificate, CertificateRevocationList } from "pkijs";
import { parseJson } from "../src/parseJson.js";
import { readBounded } from "../src/registry/transport.js";

const directory = join(import.meta.dirname, "../src/registry/crl");
const maxBytes = 128 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const read = path => readFileSync(join(directory, path));
const arkansas = new Map([
  ["fe6bd7f3178a235f97747beb8e059599a63b272e50dae22e67e3424ef679d861",
    { wallet: "Apple", initial: "7655cea9071d4f84de511f0ab82200eab26b285f60828812c624af1d9c5a5902" }],
  ["68cef1c23c01db156b1b77bfd2f9a7d5384e94c7415131c1581d362c9c6c9134",
    { wallet: "Google", initial: "b23ac0a0a7c2fa525f443d3157b4940b3e575d25f0a783e29919d46ae6ba7ab4" }],
  ["45a4c1a5f7e8b7b80d932932ff37ea500153637da3549a30f7723a4e2c7255ac",
    { wallet: "IDEMIA", initial: "ae9f536219f61e6f6bd966c0a5902bf22176e7b12bb8d5f77b48b548106b04be" }],
  ["cdef37bf4fe40b87bda9aa101bc4b7582c96ac1aa053bd46fc4e81dca689c46c",
    { wallet: "Samsung", initial: "d8005fb6fc39805ff82284ca2fed5ed7d19c162fb60707b9ca9381b18fd125cb" }],
]);
const publications = new Map([
  ["aeca3c4494a6b66ad32805ce9391388fd3b4b0890e420ea62fc2b097cea23c5d",
    "https://crl.dmv.ca.gov/iaca/root"],
  ["6468ba616a6de1f543bf16e9c75882a64df2d0bb7e38b197caf2441dbc60e232",
    "https://DWS.Colorado.Gov/Mobile/Revocations/4d2f1ad4680742d1966962ad8e3201af.crl"],
  ["9181aaa38802325b25e6d5aac973370aafc1a1561c4f1bae03a8bcf0bdaac0fc",
    "https://ws.drives.ga.gov/WebServices/NA/GSP/certificate/revocation/revocations.crl"],
  ["df00a6e5292b5bd0975f6b08026f94e8399be13bb302a21255071b6127711209",
    "https://ws.drives.ga.gov/WebServices/NA/GSp/crl/crl/revocations/91c5e8d55ef74536901c66f95d73e107.crl"],
  ["25bd462a463b6fe838fbcb1a214c74081e6e858f06cd18f4a8cff93605315234",
    "http://d175gcg0zc28ti.cloudfront.net/crl/9d5172ff-fa06-42b3-8f74-26938f7dab4c.crl"],
  ["d0f9f9ac7ec847c245b5d7ba106c31dd727b31c8c5e658a153bde83af5c347cf",
    "https://cars.dojmt.gov/gwpub/MobileCredential/Certificates/Revocations/32596dd2d20f483c974a38ca107d543e.crl"],
  ["c7878ed308233358da7055768a0c20a9dafeda0856eb88c330d2b6658460bce3",
    "https://services.mvd.newmexico.gov/services/external/crl/getList/dae1a7ad12ff4b4ab00880244876d90f.crl"],
  ["0d3985a06928690e240320838ea1d3b8bac183888254cc9fe25671c8f9ab4760",
    "https://mdlcrl.dps.ohio.gov/crl/5fcbfff2-7ac0-48c0-ac96-ff2775ed2b44.crl"],
  ["ded9020bea46090c7540724a69fbb50e814d5ea45333dfe1a78a3cd2a7f27270",
    "http://mdl-iaca-colwr.s3.us-gov-east-1.amazonaws.com/crl/028e1db0-61ad-4c87-8592-a45144d58398.crl"],
  ...Array.from(arkansas, ([pin, { wallet }]) =>
    [pin, "http://mdl.dfa.arkansas.gov/us-ar-prod-iaca-" + wallet.toLowerCase() + "-wallet.crl"]),
]);

function check(ok, reason) {
  if (!ok) throw Error("CRL " + reason);
}

function parse(bytes, Type) {
  check(bytes.length > 0 && bytes.length <= maxBytes, "size");
  const asn = fromBER(bytes, { encodingRules: "DER", maxDepth: 24, maxNodes: 16384 });
  check(asn.offset === bytes.length, "DER");
  return new Type({ schema: asn.result });
}

function authorities() {
  const originals = parseJson(read("../universal-verify/trust-list.json")).map(row => row.certificates[0].data);
  const additions = parseJson(read("../state-mdl/authorities.json")).filter(row => row.certificate)
    .map(row => Buffer.from(row.certificate, "base64"));
  const roots = [...originals, ...additions].map(data => new X509Certificate(data));
  return Array.from(publications, ([issuerSha256, publication]) => {
    const root = roots.find(candidate => sha256(candidate.raw) === issuerSha256);
    check(root?.ca && root.checkIssued(root) && root.verify(root.publicKey), "missing pinned authority");
    const cert = parse(root.raw, Certificate);
    const extension = oid => cert.extensions.find(ext => ext.extnID === oid)?.parsedValue;
    const points = extension("2.5.29.31").distributionPoints;
    check(points.length === 1 && points[0].distributionPoint.length === 1 &&
      points[0].distributionPoint[0].type === 6 && points[0].distributionPoint[0].value === publication &&
      (extension("2.5.29.15").valueBlock.valueHexView[0] & 2), "authority scope");
    const ar = arkansas.get(issuerSha256);
    const source = ar ? "https://www.dfa.arkansas.gov/mobile-id/" : publication.replace(/^http:/, "https:");
    check(source.startsWith("https://"), "HTTPS distribution");
    const key = extension("2.5.29.14").valueBlock.valueHexView;
    const issuerId = "x509_aki:" + Buffer.from(key).toString("base64url");
    const subject = oid => cert.subject.typesAndValues.find(field => field.type === oid)?.value.valueBlock.value;
    const issuer = subject("2.5.4.10"), province = subject("2.5.4.8");
    check(issuer && /^US-[A-Z]{2}$/.test(province), "authority identity");
    const metadata = { issuer, issuerId, issuerSha256, province, source };
    if (ar) {
      check(province === "US-AR" && subject("2.5.4.3") === "US-AR PROD IACA for " + ar.wallet.toUpperCase() + " Wallet",
        "wallet identity");
      Object.assign(metadata, { wallet: ar.wallet, distributionPoint: publication });
    }
    return { cert, metadata };
  });
}

function unsigned(integer) {
  const bytes = integer?.valueBlock?.valueHexView;
  check(integer instanceof Integer && bytes.length > 0 && bytes.length <= 20 && bytes[0] < 128, "integer");
  return BigInt("0x" + Buffer.from(bytes).toString("hex"));
}

function serialsOf(list, issued) {
  const serials = new Set();
  for (const row of list.revokedCertificates ?? []) {
    const serial = unsigned(row.userCertificate).toString(16);
    check(serial !== "0" && !serials.has(serial) && row.revocationDate.value <= issued, "entry");
    if (row.crlEntryExtensions) {
      const extensions = row.crlEntryExtensions.extensions;
      const [reason] = extensions;
      check(extensions.length === 1 && !reason.critical && reason.extnID === "2.5.29.21" &&
        reason.parsedValue instanceof Enumerated &&
        [0, 1, 2, 3, 4, 5, 6, 9, 10].includes(reason.parsedValue.valueBlock.valueDec), "entry scope");
    }
    serials.add(serial);
  }
  return [...serials].sort();
}

function listNumber(list, { cert, metadata }) {
  check(list.issuer.isEqual(cert.subject), "issuer");
  if (list.version === 0) {
    check(arkansas.has(metadata.issuerSha256) && !list.crlExtensions &&
      !list.revokedCertificates?.some(row => row.crlEntryExtensions), "unexpected v1 list");
    return null;
  }
  check(list.version === 1, "version");
  const extensions = list.crlExtensions?.extensions;
  const aki = extensions?.find(e => e.extnID === "2.5.29.35")?.parsedValue;
  const number = extensions?.find(e => e.extnID === "2.5.29.20")?.parsedValue;
  check(extensions?.length === 2 && extensions.every(ext => !ext.critical) && aki?.keyIdentifier && number,
    "expected complete direct list with a number and authority key identifier");
  const key = Buffer.from(aki.keyIdentifier.valueBlock.valueHexView);
  check(metadata.issuerId === "x509_aki:" + key.toString("base64url"), "issuer");
  if (aki.authorityCertSerialNumber || aki.authorityCertIssuer) {
    check(aki.authorityCertSerialNumber?.isEqual(cert.serialNumber) && aki.authorityCertIssuer?.length === 1 &&
      aki.authorityCertIssuer[0].value.isEqual(cert.issuer), "authority reference");
  }
  return unsigned(number).toString();
}

export function inspectList(list, { cert, metadata }, checkedAt, historical = false) {
  check(list.signature.isEqual(list.signatureAlgorithm) &&
    list.signature.algorithmId === "1.2.840.10045.4.3.2" && list.signature.algorithmParams === undefined &&
    list.signatureValue.valueBlock.unusedBits === 0, "signature algorithm");
  const number = listNumber(list, { cert, metadata });
  const issued = list.thisUpdate.value, expires = list.nextUpdate?.value;
  const checked = new Date(checkedAt);
  check(checked.toISOString() === checkedAt && cert.notBefore.value <= issued && expires <= cert.notAfter.value &&
    issued <= checked && issued < expires && (historical || checked < expires) &&
    expires - issued <= 100 * 86400000, "time window");
  return { ...metadata, thisUpdate: issued.toISOString(), nextUpdate: expires.toISOString(), checkedAt,
    number, serials: serialsOf(list, issued) };
}

async function authenticate(bytes, authority, checkedAt, stored = false) {
  const list = parse(bytes, CertificateRevocationList);
  const historical = stored && checkedAt === "2026-12-28T16:31:37.360Z" &&
    arkansas.get(authority.metadata.issuerSha256)?.initial === sha256(bytes);
  const details = inspectList(list, authority, checkedAt, historical);
  check(Buffer.from(list.toSchema(true).toBER()).equals(bytes) &&
    await list.verify({ issuerCertificate: authority.cert }), "signature");
  return { ...details, der: Buffer.from(bytes).toString("base64") };
}

export function readSnapshot() {
  return { bytes: read("lists.json"), release: parseJson(read("release.json")) };
}

export async function checkSnapshot({ bytes, release }, roots = authorities()) {
  check(release.sha256 === sha256(bytes) && new Date(release.checkedAt).toISOString() === release.checkedAt &&
    Object.keys(release).length === 2, "release metadata");
  const rows = parseJson(bytes);
  check(Array.isArray(rows) && rows.length === roots.length, "missing source");
  const verified = await Promise.all(roots.map((authority, index) => {
    const row = rows[index];
    check(typeof row.der === "string" && row.checkedAt <= release.checkedAt, "stored data");
    return authenticate(Buffer.from(row.der, "base64"), authority, row.checkedAt, true);
  }));
  check(encode(verified).equals(bytes), "derived data mismatch");
  return verified;
}

function toDer(bytes) {
  if (bytes[0] === 0x30) return bytes;
  const pem = /^-----BEGIN X509 CRL-----\r?\n([A-Za-z0-9+/\r\n]+={0,2})\r?\n-----END X509 CRL-----\s*$/.exec(
    Buffer.from(bytes).toString("latin1"));
  check(pem, "format");
  const der = Buffer.from(pem[1], "base64");
  check(der.toString("base64") === pem[1].replace(/[\r\n]/g, ""), "PEM data");
  return der;
}

export function chooseNewer(previous, proposed) {
  if (previous.der === proposed.der) return previous;
  check(proposed.thisUpdate > previous.thisUpdate && (previous.number === null ||
    (proposed.number !== null && BigInt(proposed.number) > BigInt(previous.number))),
    "rollback or reissued number");
  return proposed;
}

// A failed download can leave the daily candidate behind an open proposal for one issuer.
export function mergeLists(pending, candidate) {
  return pending.map((saved, i) => {
    const fresh = candidate[i];
    check(saved.issuerSha256 === fresh.issuerSha256, "issuer order");
    if (saved.der === fresh.der) return saved;
    if (fresh.thisUpdate < saved.thisUpdate) return chooseNewer(fresh, saved);
    return chooseNewer(saved, fresh);
  });
}

export async function refreshPending(pending, candidate, now = new Date(), baseline = readSnapshot()) {
  const roots = authorities();
  // An open bot proposal may predate the four Arkansas pins. Fill only that suffix from reviewed main.
  const priorCount = roots.length - arkansas.size;
  const legacy = parseJson(pending.bytes).length === priorCount;
  const saved = await checkSnapshot(pending, legacy ? roots.slice(0, priorCount) : roots);
  if (legacy) saved.push(...(await checkSnapshot(baseline, roots)).slice(priorCount));
  const fresh = await checkSnapshot(candidate, roots);
  const checkedAt = candidate.release.checkedAt;
  check(pending.release.checkedAt <= checkedAt && checkedAt <= now.toISOString(), "clock rollback");
  const lists = mergeLists(saved, fresh);
  if (!legacy && lists.every((row, i) => row === saved[i])) return null;
  for (const [i, row] of lists.entries()) {
    if (row !== saved[i]) check(row.checkedAt === checkedAt && now < new Date(row.nextUpdate), "stale update");
  }
  const bytes = encode(lists);
  const next = { bytes, release: { checkedAt, sha256: sha256(bytes) } };
  await checkSnapshot(next, roots);
  return next;
}

export async function update(current, fetcher = fetch, now = new Date(), warn = console.warn) {
  const roots = authorities();
  const previous = await checkSnapshot(current, roots);
  const checkedAt = now.toISOString();
  check(checkedAt >= current.release.checkedAt, "clock rollback");
  const outcomes = await Promise.allSettled(roots.map(async (root, i) => {
    const response = await fetcher(root.metadata.distributionPoint ?? root.metadata.source, {
      signal: AbortSignal.timeout(20000), credentials: "omit", redirect: "error",
    });
    const next = await authenticate(toDer(await readBounded(response, maxBytes)), root, checkedAt);
    return chooseNewer(previous[i], next);
  }));
  const lists = outcomes.map((result, i) => {
    if (result.status === "fulfilled") return result.value;
    warn("::warning::Unavailable, stale or invalid CRL. Retaining reviewed copy for " + (roots[i].metadata.distributionPoint ?? roots[i].metadata.source));
    return previous[i];
  });
  check(outcomes.some(result => result.status === "fulfilled"), "all sources failed");
  const bytes = encode(lists), release = { checkedAt, sha256: sha256(bytes) };
  return release.sha256 === current.release.sha256 ? null : { bytes, release };
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "--check";
  check(process.argv.length <= 3 && ["--check", "--update"].includes(mode), "expected --check or --update");
  if (mode === "--update") {
    const next = await update(readSnapshot());
    if (next) {
      await checkSnapshot(next);
      writeRegistrySnapshot(directory, { "lists.json": next.bytes }, next.release);
    }
  }
  const lists = await checkSnapshot(readSnapshot());
  console.log("Verified", lists.length, "signed document signer revocation lists");
}

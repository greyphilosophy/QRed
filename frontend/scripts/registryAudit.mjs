import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { decode as fromBase58 } from "base58-universal";
import { source as bankSource } from "./updateFdic.mjs";
import { manualPublications } from "../src/mdoc/stateMdl.js";
import { universalVerifyCandidates } from "../src/mdoc/universalVerify.js";
import { signerLists, stateAuthorities, trustList, trustRelease } from "../src/mdoc/mobileTrustData.js";
import { recoveredKeys, recoverySource } from "../src/vc/barcodeKeys.js";
import { validatePublication } from "../src/registry/statusSources.js";
import { caIssuer, caMethod, caKey } from "../src/vc/california.js";
import mirrors from "../src/registry/statusMirrors.json" with { type: "json" };
import accounts from "../src/registry/account-issuers.json" with { type: "json" };
import pins from "../src/trustedAuthorities.json" with { type: "json" };
import gov from "../src/registry/dotgov/release.json" with { type: "json" };
import ror from "../src/registry/ror/release.json" with { type: "json" };
import fdic from "../src/registry/fdic/release.json" with { type: "json" };
import vci from "../src/registry/vci/release.json" with { type: "json" };

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const registryFile = path => readFileSync(new URL("../src/registry/" + path, import.meta.url));
const namespace = "org.iso.18013.5.1";
const packageUrl = "https://github.com/universal-verify/trust-list/blob/88c26fa1580b38fc7edb958b572b3a6a36f2c847/trust-list.json";
const accountUrl = "https://github.com/greyphilosophy/QRed/blob/35f6a87fed72ae701c04837ab374fdaf77ad3f09/frontend/src/trustedAuthorities.json";

function mobileRoots() {
  const { checkedAt, sha256, version } = trustRelease;
  assert.equal(sha256, "1b8d563033d7d24f0f528072f105f36fbc313b038e4ba74cf02624251a4bef7d",
    "Review the new Universal Verify public revision, evidence and issuer scope");
  assert.equal(digest(registryFile("universal-verify/trust-list.json")), sha256);
  const reviewed = new Map();
  for (const entry of trustList) {
    const { data, source } = entry.certificates[0];
    const cert = new X509Certificate(data);
    const province = cert.subject.match(/^ST=(US-[A-Z]{2})$/m)?.[1];
    const candidate = universalVerifyCandidates({ country: "US", province, namespaces: [namespace],
      docType: namespace + ".mDL" }).find(row => row.issuerId === entry.issuer_id);
    const publicSource = source.startsWith("https://");
    if (candidate) {
      assert(publicSource && cert.ca && cert.checkIssued(cert) && cert.verify(cert.publicKey));
      assert.equal(candidate.certificate, cert.raw.toString("base64"));
    }
    const hash = digest(cert.raw);
    reviewed.set(hash, {
      kind: "mobile", name: candidate?.issuer ?? entry.name, province, identifier: entry.issuer_id,
      basis: candidate ? "registry" : "excluded",
      use: candidate ? "Mobile license · third-party registry" : "Excluded",
      publisher: "Universal Verify v" + version, source: packageUrl, retrievedAt: "2026-12-16", checkedAt,
      snapshotSha256: sha256,
      ...(publicSource && { publication: source }),
      sha256: hash, fingerprintOf: "DER certificate",
      method: candidate ? "Compare the certificate in the npm-authenticated list and its cited publication. Check issuer ID, jurisdiction and chain. No direct state pin."
        : source.includes("@") ? "Email-only source. Retained in the original file for inspection. No issuer authority."
          : "Outside the approved US mobile license scope. No issuer authority.",
    });
  }
  const directSnapshot = digest(registryFile("state-mdl/authorities.json"));
  const knownSnapshot = directSnapshot === "e749b173e9ee6dbb1aa2b72c523db7f424d2b59471d25658ade7f6a2d80739a1";
  const retrievalDates = { "US-MT": "2026-12-17", "US-NM": "2026-12-18" };
  for (const row of stateAuthorities) {
    const { issuer, issuerId, province, checkedAt, source, certificateUrl, sha256, archiveSha256, pemSha256 } = row;
    const existing = reviewed.get(sha256);
    const retrievedAt = retrievalDates[province] ?? "2026-12-16";
    const downloadSha256 = archiveSha256 ?? pemSha256;
    const comparison = downloadSha256
      ? "Compare the published download and extracted DER with both pins."
      : "Decode the published PEM and compare the complete DER certificate with the pin.";
    if (row.certificateRef) assert(existing?.identifier === issuerId && existing.province === province);
    else assert.equal(digest(Buffer.from(row.certificate, "base64")), sha256);
    reviewed.set(sha256, {
      kind: "mobile", basis: "direct", name: issuer, province, identifier: issuerId, use: "Mobile license · direct publication",
      publisher: issuer, source, publication: certificateUrl, checkedAt,
      ...(existing && { alsoListedBy: packageUrl }),
      ...(knownSnapshot && { retrievedAt }), snapshotSha256: directSnapshot,
      sha256, fingerprintOf: "DER certificate", ...(downloadSha256 && { downloadSha256 }),
      method: (manualPublications.includes(province) ? "Manual review only. " : "") + comparison + " Check issuer ID, jurisdiction and chain.",
    });
  }
  return [...reviewed.values()];
}

function revocations(roots) {
  return signerLists.map(row => {
    const { issuer, province, source, issuerId, issuerSha256, number, thisUpdate, nextUpdate, checkedAt } = row;
    assert(roots.some(root => root.sha256 === issuerSha256 && root.identifier === issuerId &&
      root.province === province && root.basis !== "excluded"), "Revocation list has no eligible public root");
    return {
      kind: "crl", name: row.wallet ? issuer + " · " + row.wallet : issuer, province, identifier: issuerId, use: "Signer revocations only",
      publisher: issuer, source, checkedAt, retrievedAt: checkedAt.slice(0, 10), number: number ?? "Unnumbered", thisUpdate, nextUpdate, issuerSha256,
      sha256: digest(Buffer.from(row.der, "base64")), fingerprintOf: "DER revocation list",
      method: row.distributionPoint ? "Verify the signature and issue time against the wallet root. Distribution point " + row.distributionPoint :
        "Verify the list signature with the identified root. Compare the list number and update window.",
    };
  });
}

function otherKeys() {
  const account = accounts.issuers.flatMap(issuer => issuer.keys.map(key => {
    assert.equal(key.publicKeyBase64Url, "QRednAIyIHhQgh3hpOQ4RXxVy0zVRKqZV1wUPhyPOWQ", "Review the public account pin source");
    assert.equal(pins[key.id], key.publicKeyBase64Url);
    assert.equal(key.algorithm, "Ed25519");
    return {
      kind: "account", name: issuer.organization, identifier: key.id, use: "QRed account attestations only",
      publisher: issuer.organization, source: accountUrl, retrievedAt: "2026-12-16", effectiveAt: key.effectiveAt,
      sha256: digest(Buffer.from(key.publicKeyBase64Url, "base64url")), fingerprintOf: "Raw Ed25519 public key",
      method: "Match the original QRed publication and installation pin. QRed attests to accounts only.",
    };
  }));
  assert.equal(account.length, Object.keys(pins).length);
  const printed = Object.entries(recoveredKeys).map(([iin, key]) => ({
    kind: "printed", name: key.name, province: "US-" + key.state, identifier: iin + " · " + key.field,
    use: "Signature comparison only · issuer unconfirmed", publisher: "Ryan Fahey, Keys Not Included",
    source: recoverySource, retrievedAt: "2026-12-16", sha256: digest(Buffer.from(key.point, "hex")),
    fingerprintOf: "Compressed P-256 point (33 bytes)",
    method: "Compare the published point. Recovery establishes no DMV ownership or mobile license authority.",
  }));
  const status = mirrors.map(mirror => {
    const { issuer, id, label, purpose, publish, publicKeyMultibase, keyCheckedAt, keySource } = mirror;
    if (publish) validatePublication(mirror);
    if (issuer === caIssuer) assert(publish?.verificationMethod === caMethod && publicKeyMultibase === caKey);
    const key = fromBase58(publicKeyMultibase.slice(1));
    assert(publicKeyMultibase.startsWith("z") && key.length === 35 && key[0] === 0x80 && key[1] === 0x24 && [2, 3].includes(key[2]));
    return {
      kind: "status", name: label ?? issuer, identifier: publish?.verificationMethod ?? issuer,
      use: (issuer === caIssuer ? "California DL/ID barcode and status list · " : "Status list · ") + purpose,
      publisher: issuer, source: publish?.didDocument ?? keySource, publication: id, publicKeyMultibase,
      checkedAt: keyCheckedAt, sha256: digest(key.subarray(2)), fingerprintOf: "Compressed P-256 point (33 bytes)",
      method: publish ? "Compare the issuer DID assertion method and key. Verify the signed list ID and purpose separately."
        : "Check the published key independently. Verify the signed list ID and purpose separately.",
    };
  });
  return [...account, ...printed, ...status];
}

function directories() {
  const vciRepo = "https://github.com/the-commons-project/vci-directory/blob/";
  const ref = vci.sha256 === "a133e4ad29d5e978d9b22821846396da4866478e099da57d7d0d64e3985b7995"
    ? "8ca67d89814117e5c81863b8c06f87295be34e26" : "main";
  const cert = new X509Certificate(registryFile("vci/vci_snapshot.crt"));
  return {
    vci: { publisher: "VCI Directory · The Commons Project", source: vciRepo + ref + "/logs/vci_snapshot.json",
      publication: vciRepo + ref + "/vci_snapshot.crt", signature: vciRepo + ref + "/logs/vci_snapshot.sig",
      issuerSha256: digest(cert.raw), checkedAt: vci.checkedAt, snapshotSha256: vci.sha256,
      method: "Verify the detached SHA-512 signature and match the exact issuer URL. Compare the JWK thumbprint and retrieval date." },
    dotgov: { publisher: "CISA", source: "https://raw.githubusercontent.com/cisagov/dotgov-data/" + gov.commit + "/current-full.csv",
      method: "Match the registered domain and registrant in the unsigned CSV at the listed revision." },
    ror: { publisher: "Research Organization Registry", sourceMd5: ror.sourceMd5, source: "https://zenodo.org/records/" + ror.record,
      method: "Match this domain, ROR ID and display name to one active organization in the unsigned release." },
    fdic: { publisher: "FDIC BankFind", source: bankSource,
      method: "Match the active bank, certificate number and exact website host. The unsigned live query may have changed." },
  };
}

export function registryAudit() {
  const roots = mobileRoots();
  const records = [...roots, ...revocations(roots), ...otherKeys()];
  const sources = directories();
  for (const [id, { checkedAt, publishedAt, sha256, sourceSha256 }] of Object.entries({ dotgov: gov, fdic, ror })) {
    Object.assign(sources[id], { checkedAt, retrievedAt: checkedAt.slice(0, 10), publishedAt, snapshotSha256: sha256, sourceSha256 });
  }
  for (const row of [...records, ...Object.values(sources)]) {
    assert(row.source && Number.isFinite(Date.parse(row.checkedAt ?? row.retrievedAt)), "Missing public evidence for " + row.name);
    for (const link of [row.source, row.publication, row.signature, row.alsoListedBy]) {
      if (link === undefined) continue;
      const url = new URL(link);
      assert(url.protocol === "https:" && !url.username && !url.password, "Expected public HTTPS evidence");
    }
  }
  return { records, directories: sources };
}

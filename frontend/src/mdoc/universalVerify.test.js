import { Buffer } from "node:buffer";
import { X509Certificate } from "node:crypto";
import { fromBER } from "asn1js";
import { Certificate } from "pkijs";
import { afterEach, expect, it, vi } from "vitest";
import { decodeBase64Url } from "../byteCodec.js";
import { parseAuthorityCertificate } from "./certificates.js";
import * as mobileTrustData from "./mobileTrustData.js";
import { publicMdlCandidates } from "./stateMdl.js";
import { universalVerifyCandidates } from "./universalVerify.js";

const namespace = "org.iso.18013.5.1";
const scope = { country: "US", province: "US-AZ", docType: namespace + ".mDL", namespaces: [namespace] };
const arizona = mobileTrustData.trustList.find(row => row.name === "Arizona Department of Transportation");

afterEach(() => vi.restoreAllMocks());

it("binds the actual bundled candidates to self-signed state authorities and upstream key identifiers", async () => {
  const states = ["AZ", "AR", "CA", "GA", "HI", "ND", "OK", "VA", "WV"];
  const displayNames = { VA: "Virginia (VA mID IACA-A)", WV: "West Virginia (WV)" };
  for (const state of states) {
    const province = "US-" + state;
    const candidates = universalVerifyCandidates({ ...scope, province });
    expect(candidates.length).toBeGreaterThan(0);
    for (const { certificate, issuerId, issuer, issuerSource } of candidates) {
      // Buffer.from tolerates wrapped PEM text even if its line breaks change the browser decoder's padding.
      const bytes = decodeBase64Url(certificate);
      const root = new X509Certificate(bytes);
      expect(root.ca && root.checkIssued(root) && root.verify(root.publicKey)).toBe(true);
      expect(root.subject.split("\n")).toEqual(expect.arrayContaining(["C=US", "ST=" + province]));
      const parsed = new Certificate({ schema: fromBER(bytes, { encodingRules: "DER", maxDepth: 24, maxNodes: 1024 }).result });
      expect(await parsed.verify(parsed)).toBe(true);
      const ski = parsed.extensions.find(ext => ext.extnID === "2.5.29.14").parsedValue.valueBlock.valueHexView;
      expect(issuerId).toBe("x509_aki:" + Buffer.from(ski).toString("base64url"));
      const row = mobileTrustData.trustList.find(entry => entry.issuer_id === issuerId);
      expect(issuer).toBe(displayNames[state] ?? row.name);
      expect(issuerSource.source).toBe(row.certificates[0].source);
      expect(issuerSource.source).toMatch(/^https:\/\/[a-z.]+\.gov\//);
    }
  }
});

it("validates direct roots in the browser and keeps distinct published keys during rotation", async () => {
  expect(mobileTrustData.stateAuthorities.map(row => row.province)).toEqual(["US-CO", "US-GA", "US-IL", "US-MT", "US-NM", "US-OH", "US-PR"]);
  for (const state of mobileTrustData.stateAuthorities) {
    const { province, issuer, issuerId, source, sha256 } = state;
    const candidates = await publicMdlCandidates({ ...scope, province });
    expect(candidates[0]).toMatchObject({ issuer, issuerId, issuerSource: { provider: issuer, source, sha256 } });
    expect(new Set(candidates.map(row => row.certificate)).size).toBe(candidates.length);
    const bytes = decodeBase64Url(candidates[0].certificate);
    const { cert: root } = await parseAuthorityCertificate(bytes, candidates[0].issuerSource.sha256);
    expect(await root.verify(root)).toBe(true);
    const ext = oid => root.extensions.find(item => item.extnID === oid);
    expect(ext("2.5.29.19")).toMatchObject({ critical: true, parsedValue: { cA: true, pathLenConstraint: 0 } });
    expect(ext("2.5.29.15").critical).toBe(true);
    const padded = province === "US-OH" || province === "US-PR";
    const bits = ext("2.5.29.15").parsedValue.valueBlock;
    expect([...bits.valueHexView]).toEqual(padded ? [6, 0] : [6]);
    expect(bits.unusedBits).toBe(padded ? 7 : 1);
    if (province === "US-IL") {
      expect(ext("2.5.29.37")).toMatchObject({ critical: false, parsedValue: { keyPurposes: ["1.0.18013.5.1.2"] } });
    } else expect(ext("2.5.29.37")).toBeUndefined();
    const ski = ext("2.5.29.14").parsedValue.valueBlock.valueHexView;
    expect(issuerId).toBe("x509_aki:" + Buffer.from(ski).toString("base64url"));
    for (const other of universalVerifyCandidates({ ...scope, province })) {
      expect(candidates.some(row => row.certificate === other.certificate)).toBe(true);
    }
  }
});

it("uses only the New Mexico root that matches both the MVD publication and the signer revocation list", async () => {
  const province = "US-NM";
  const list = mobileTrustData.signerLists.find(row => row.province === province);
  const candidates = await publicMdlCandidates({ ...scope, province });
  expect(candidates).toHaveLength(1);
  const [root] = candidates;
  expect(root).toMatchObject({
    issuerId: list.issuerId,
    issuerSource: { sha256: list.issuerSha256, source: "https://www.mvd.newmexico.gov/nm-drivers-licenses-ids/new-mexico-mobile-id/" },
  });
  const record = mobileTrustData.trustList.find(row => row.issuer_id === list.issuerId);
  expect(decodeBase64Url(root.certificate)).toEqual(new Uint8Array(new X509Certificate(record.certificates[0].data).raw));
  const [published] = record.certificates;
  const substituted = { ...record, certificates: [{ ...published, data: arizona.certificates[0].data }] };
  vi.spyOn(mobileTrustData, "trustList", "get").mockReturnValue([substituted]);
  await expect(publicMdlCandidates({ ...scope, province })).resolves.toEqual([]);
});

it.each(["US-OH", "US-PR"])("accepts padded Key Usage only on the reviewed %s state pin", async province => {
  // These authorities explicitly encode the ninth Key Usage bit as zero. An otherwise identical
  // encoding in a replacement root or locally configured anchor must not broaden the profile.
  const [candidate] = await publicMdlCandidates({ ...scope, province });
  const bytes = decodeBase64Url(candidate.certificate);
  const hash = candidate.issuerSource.sha256;
  await expect(parseAuthorityCertificate(bytes)).resolves.toBeNull();
  await expect(parseAuthorityCertificate(bytes, "0".repeat(64))).resolves.toBeNull();
  const changed = bytes.slice();
  changed[changed.length - 1] ^= 1;
  await expect(parseAuthorityCertificate(changed, hash)).resolves.toBeNull();
  const index = Buffer.from(bytes).indexOf(Buffer.from("0303070600", "hex"));
  expect(index).toBeGreaterThan(0);
  const extraUse = bytes.slice();
  extraUse[index + 4] = 0x80;
  await expect(parseAuthorityCertificate(extraUse, hash)).resolves.toBeNull();
});

it("requires the Illinois state pin and the exact reviewed root for noncritical mDL Extended Key Usage", async () => {
  const [candidate] = await publicMdlCandidates({ ...scope, province: "US-IL" });
  const bytes = decodeBase64Url(candidate.certificate);
  const pin = "0c8a14f9741dd8e2faaaa2ebd755d97ba6c342cdc28acc6232b61bbbcb0ea20e";
  expect(candidate.issuerSource).toMatchObject({ provider: "Illinois Secretary of State", sha256: pin });
  await expect(parseAuthorityCertificate(bytes)).resolves.toBeNull();
  await expect(parseAuthorityCertificate(bytes, "0".repeat(64))).resolves.toBeNull();
  const changed = bytes.slice();
  changed[changed.length - 1] ^= 1;
  await expect(parseAuthorityCertificate(changed, pin)).resolves.toBeNull();
});

it.each(["US-CO", "US-IL", "US-MT", "US-NM", "US-OH", "US-PR"])("requires independently pinned %s bytes even when an issuer ID is reused", async province => {
  const state = mobileTrustData.stateAuthorities.find(row => row.province === province);
  const record = mobileTrustData.trustList.find(row => row.issuer_id === state.issuerId);
  const list = vi.spyOn(mobileTrustData, "trustList", "get");
  for (const rows of [[], [record, record], [{ ...record, certificates: arizona.certificates }]]) {
    list.mockReturnValue(rows);
    await expect(publicMdlCandidates({ ...scope, province })).resolves.toEqual([]);
  }
});

it.each([
  { country: "GB" }, { docType: "org.example.other" }, { namespaces: [] },
  { namespaces: [namespace + ".US"] }, { namespaces: [namespace, "org.example.other"] },
])("does not confer state trust outside the ISO mobile license scope %j", async mismatch => {
  for (const province of ["US-GA", "US-IL", "US-MT", "US-NM", "US-OH", "US-PR"]) {
    await expect(publicMdlCandidates({ ...scope, province, ...mismatch })).resolves.toEqual([]);
  }
});

it.each([
  { country: "JP" }, { province: undefined }, { province: "US-XX" },
  { province: "US-IA" }, { province: "US-MT" }, { province: "US-NM" }, { province: "US-CO" }, { province: "US-IL" }, { province: "US-OH" }, { province: "US-PR" },
  { docType: "org.example.other" }, { namespaces: [] }, { namespaces: [namespace + ".US"] },
  { namespaces: [namespace, "org.example.other"] },
])("does not broaden the scope of the list for %j", mismatch => {
  expect(universalVerifyCandidates({ ...scope, ...mismatch })).toEqual([]);
});

it("withholds candidates for unauthorized or ambiguous provenance, malformed PEM and oversized lists", () => {
  const [pem] = arizona.certificates;
  const list = vi.spyOn(mobileTrustData, "trustList", "get");
  for (const rows of [
    [{ ...arizona, entity_type: "commercial" }],
    [{ ...arizona, name: "Unreviewed authority" }],
    [{ ...arizona, certificates: [pem, pem] }],
    ...["http://azmvdnow.gov/certificates/", "https://azmvdnow.gov.invalid/", "https://azmvdnow.gov@invalid/"]
      .map(source => [{ ...arizona, certificates: [{ ...pem, source }] }]),
    [{ ...arizona, certificates: [{ ...pem, data: pem.data + pem.data }] }],
    Array(65).fill(arizona),
  ]) {
    list.mockReturnValue(rows);
    expect(universalVerifyCandidates(scope)).toEqual([]);
  }
});

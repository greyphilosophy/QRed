import { Buffer } from "node:buffer";
import { X509Certificate } from "node:crypto";
import { fromBER } from "asn1js";
import { Certificate } from "pkijs";
import { afterEach, expect, it, vi } from "vitest";
import { decodeBase64Url } from "../byteCodec.js";
import * as mobileTrustData from "./mobileTrustData.js";
import { universalVerifyCandidates } from "./universalVerify.js";

const namespace = "org.iso.18013.5.1";
const scope = { country: "US", province: "US-AZ", docType: namespace + ".mDL", namespaces: [namespace] };
const arizona = mobileTrustData.trustList.find(row => row.name === "Arizona Department of Transportation");

afterEach(() => vi.restoreAllMocks());

it("binds the actual bundled candidates to self-signed state authorities and upstream key identifiers", async () => {
  const states = ["AZ", "AR", "CA", "GA", "HI", "MT", "NM", "ND", "OK", "VA", "WV"];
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

it.each([
  { country: "JP" }, { province: undefined }, { province: "US-XX" },
  { province: "US-IA" }, { province: "US-CO" }, { province: "US-IL" },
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

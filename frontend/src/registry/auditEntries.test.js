import { Buffer } from "node:buffer";
import { decode as fromBase58 } from "base58-universal";
import { createHash, X509Certificate } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { auditEntries, auditRecord } from "./auditEntries.js";
import { signerLists, stateAuthorities, trustList } from "../mdoc/mobileTrustData.js";
import { publicMdlCandidates } from "../mdoc/stateMdl.js";
import { recoveredKeys } from "../vc/barcodeKeys.js";
import anchors from "../mdoc/trustAnchors.json";
import printedAuthorities from "../vc/barcodeAuthorities.json";
import mirrors from "./statusMirrors.json";
import pins from "../trustedAuthorities.json";
import directory from "./vci/vci_snapshot.json";
import domains from "./dotgov/domains.json";
import organizations from "./ror/domains.json?raw";
import banks from "./fdic/domains.json?raw";

const index = JSON.parse(import.meta.env.QRED_REGISTRY_INDEX);
const group = kind => auditEntries(index.audit, kind);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const namespace = "org.iso.18013.5.1";

afterEach(() => vi.unstubAllGlobals());

it("accounts for every public root exactly once and separates evidence from actual scope", async () => {
  const roots = group("mobile");
  const published = trustList.map(row => digest(new X509Certificate(row.certificates[0].data).raw));
  expect(roots.map(row => row.sha256).sort()).toEqual([...new Set([...published, ...stateAuthorities.map(row => row.sha256)])].sort());
  for (const root of roots) {
    const candidates = await publicMdlCandidates({ country: "US", province: root.province,
      namespaces: [namespace], docType: namespace + ".mDL" });
    const eligible = candidates.find(row => row.issuerId === root.identifier &&
      digest(Buffer.from(row.certificate, "base64")) === root.sha256);
    expect(Boolean(eligible)).toBe(root.use !== "Excluded");
    if (eligible) expect([root.source, root.publication]).toContain(eligible.issuerSource.source);
  }
  const iowa = roots.find(row => row.province === "US-IA");
  expect(iowa).toMatchObject({ use: "Excluded", method: expect.stringMatching(/Email-only/) });
  expect(iowa).not.toHaveProperty("publication");
  for (const row of stateAuthorities) {
    expect(roots.find(root => root.sha256 === row.sha256)).toMatchObject({
      publication: row.certificateUrl, source: row.source, checkedAt: row.checkedAt,
      ...(row.province === "US-MT" ? {} : { downloadSha256: row.archiveSha256 ?? row.pemSha256 }),
    });
  }
  const newMexico = roots.filter(row => row.province === "US-NM");
  expect(newMexico).toHaveLength(1);
  expect(newMexico[0]).toMatchObject({
    basis: "direct", retrievedAt: "2026-12-18", alsoListedBy: expect.stringContaining("universal-verify/trust-list"),
    downloadSha256: "561ee3f628a24b124f235085eddb703075006a28493991f7ed439707e67bbc09",
    sha256: "c7878ed308233358da7055768a0c20a9dafeda0856eb88c330d2b6658460bce3",
  });
  const montana = roots.find(row => row.province === "US-MT");
  expect(montana).toMatchObject({ basis: "direct", retrievedAt: "2026-12-17", method: expect.stringMatching(/Manual review.*DER certificate/),
    sha256: "d0f9f9ac7ec847c245b5d7ba106c31dd727b31c8c5e658a153bde83af5c347cf",
    alsoListedBy: expect.stringContaining("universal-verify/trust-list") });
  expect(montana).not.toHaveProperty("downloadSha256");
  expect(roots.find(row => row.province === "US-IL").method).toContain("Manual review");
  expect(group("crl").map(row => [row.issuerSha256, row.sha256])).toEqual(
    signerLists.map(row => [row.issuerSha256, digest(Buffer.from(row.der, "base64"))]));
});

it("keeps recovered keys, account service and status pins apart from trusted document issuers", () => {
  // A new deployment authority requires a separate public evidence review.
  expect(anchors).toEqual([]);
  expect(printedAuthorities).toEqual([]);
  expect(group("printed").map(row => [row.identifier, row.sha256])).toEqual(
    Object.entries(recoveredKeys).map(([iin, key]) => [iin + " · " + key.field, digest(Buffer.from(key.point, "hex"))]));
  expect(group("printed").every(row => row.use.includes("issuer unconfirmed"))).toBe(true);
  expect(group("account").map(row => row.sha256)).toEqual(Object.values(pins).map(pin => digest(Buffer.from(pin, "base64url"))));
  expect(group("status").map(row => [row.source, row.publication, row.sha256])).toEqual(
    mirrors.map(row => [row.publish?.didDocument ?? row.keySource, row.id, digest(fromBase58(row.publicKeyMultibase.slice(1)).subarray(2))]));
  for (const row of index.audit.records) {
    expect(row.source).toMatch(/^https:\/\//);
    expect(Date.parse(row.retrievedAt ?? row.checkedAt)).toBeGreaterThan(0);
    expect(row.method).toBeTruthy();
  }
});

it("preserves the signed issuer/key pairing, including missing, shared and historical entries", async () => {
  const rows = group("vci");
  const expected = directory.issuerInfo.flatMap(({ issuer, keys, lastRetrieved }) =>
    (keys.length ? keys : [null]).map(key => {
      const { crv, kty, x, y } = key ?? {};
      return [issuer.iss, lastRetrieved, key ? digest(JSON.stringify({ crv, kty, x, y })) : undefined,
        !key ? "No key in this snapshot" : x.length !== 43 || y.length !== 43 ? "Excluded · unsupported coordinate length"
          : lastRetrieved !== directory.time ? "SMART Health Card · historical key" : "SMART Health Card · listed key"];
    }));
  expect(rows.map(row => [row.identifier, row.retrievedAt, row.sha256, row.use])).toEqual(expected);
  const counts = Object.groupBy(rows, row => row.keyId);
  expect(rows.every(row => !row.keyId || row.issuerCount === counts[row.keyId].length)).toBe(true);
  const record = await auditRecord(index, rows[0]);
  expect(record.signature).toMatch(/vci_snapshot.sig$/);
  expect(record.issuerSha256).toMatch(/^[a-f0-9]{64}$/);
});

it.each([["dotgov", domains], ["ror", JSON.parse(organizations)], ["fdic", JSON.parse(banks)]])(
  "reproduces every %s row without granting authority or looking up a host", async (kind, directory) => {
    const fetch = vi.fn(() => { throw Error("Unexpected network access"); });
    vi.stubGlobal("fetch", fetch);
    const entries = group(kind);
    expect(entries.map(row => row.identifier)).toEqual(Object.keys(directory));
    const row = entries.at(-1);
    const record = await auditRecord(index, row);
    expect(record).toMatchObject({ commit: index.commit, use: "Directory context only",
      sha256: digest(JSON.stringify([row.identifier, directory[row.identifier]])) });
    expect(record.source).toMatch(/^https:\/\//);
    expect((await auditRecord(index, { ...row, name: row.name + "!" })).sha256).not.toBe(record.sha256);
    expect(fetch).not.toHaveBeenCalled();
  });

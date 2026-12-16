import { Buffer } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyLicenseCredential } from "./verifyLicense.js";
import * as published from "./barcodeKeys.js";
import authorities from "./barcodeAuthorities.json" with { type: "json" };
import { ascii85, derSignature } from "./barcodeSignatureBytes.js";
import { barcode, barcodeChain, legacyCard, pack85, standardCard } from "./testSupport/printedLicense.js";
import * as mobileTrust from "../mdoc/mobileTrustData.js";
import { createHash } from "node:crypto";

const read = text => verifyLicenseCredential(text, null);
const pairs = Object.entries(published.recoveredKeys);
const originals = [...authorities];
const certFiles = ({ root, signer }) => [
  new File(["-----BEGIN CERTIFICATE-----\n" + signer + "\n-----END CERTIFICATE-----\n"], "leaf.pem"),
  new File([Buffer.from(root, "base64")], "root.der"),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-15"));
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network access"); }));
  authorities.splice(0);
});

afterEach(() => {
  authorities.splice(0, authorities.length, ...originals);
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(pairs)("verifies %s offline, binds every byte to the right recovered key and withholds unmatched data", async (iin, profile) => {
  const keys = { ...published.recoveredKeys };
  const installed = vi.spyOn(published, "recoveredKeys", "get");
  for (const size of [88, 89, 90]) {
    const { text, point } = legacyCard(iin, profile, { size, prefix: size === 89 ? "\n" : "" });
    expect(await read(text)).toEqual({ proofValid: false, recoveredMismatch: true });
    installed.mockReturnValue({ ...keys, [iin]: { ...profile, point } });
    const result = await read(text);
    expect(result).toMatchObject({ printed: "recovered", proofValid: true, issuer: profile.name,
      issuerTrusted: false, status: "unavailable" });
    expect(result.fields.map(item => item.id)).toEqual(["DAC", "DCS", "DAJ", "DAQ"]);
    for (const change of [text.replace("SMITH", "SMYTH"), text.replace("F987", "F887"),
      text.slice(0, 17) + "01" + text.slice(19)]) {
      expect(await read(change)).toEqual({ proofValid: false, recoveredMismatch: true });
    }
    expect(await read(text.replace("DAJ" + profile.state, "DAJWA"))).toEqual({ proofValid: false, recoveredMismatch: true });
    await expect(read(text.replace(iin, "999999"))).rejects.toThrow();
    await expect(read(text.slice(0, -2) + "~\r")).rejects.toThrow();
  }
});

it("accepts the consistent one-entry offset error only under the actual state signature", async () => {
  const [iin, profile] = pairs[0];
  const { text, point } = legacyCard(iin, { ...profile, state: "WA" }, { shift: -10 });
  vi.spyOn(published, "recoveredKeys", "get").mockReturnValue({ [iin]: { ...profile, point } });
  expect((await read(text)).proofValid).toBe(true);
  expect((await read(text.replace("SMITH", "SMYTH"))).proofValid).toBe(false);
  await expect(read(text.replace("DL0031", "DL0032"))).rejects.toThrow();
  await expect(read(barcode(iin, ["DLDAJNY\r", "ZNZNA01\r"], "10", -10))).rejects.toThrow();
});

it("rejects truncated, overflowing or noncanonical Ascii85 and non-minimal DER", () => {
  expect([...ascii85("9jqo^")]).toEqual([77, 97, 110, 32]);
  for (const input of ["", "!", "z", "uuuuu", "!!!!! ", "!\"", "<~test~>"]) {
    expect(() => ascii85(input)).toThrow();
  }
  for (const hex of ["300602010102010100", "3006020180020101", "300702020001020101",
    "3006020100020101", "3006020101030102", "30050201010200"]) {
    expect(() => derSignature(Buffer.from(hex, "hex"))).toThrow();
  }
});

it("checks the full v12 payload and tries multiple reviewed signer certificates for one IIN", async () => {
  const chain = await barcodeChain();
  const text = await standardCard(chain, false);
  const pending = await read(text);
  expect(pending).toMatchObject({ proofValid: null, iin: "636000" });
  expect(pending.fields).toBeUndefined();
  expect(await pending.checkCertificates(certFiles(chain.installed))).toMatchObject({
    proofValid: true, supplied: true, issuerTrusted: false, status: "unavailable" });
  authorities.push((await barcodeChain({ expires: "2026-09-01" })).installed,
    (await barcodeChain()).installed, chain.installed);
  const checked = await read(text);
  expect(checked).toMatchObject({ proofValid: true, issuerTrusted: true, issuer: "Fictional licensing office" });
  expect(checked.unsigned).toEqual([]);
  for (const altered of [text.replace("TEST", "EDIT"), text.replace("ZVA01", "ZVA02"),
    text.replace("636000", "636001")]) expect((await read(altered)).fields).toBeUndefined();
  expect(await read(text.replace("TEST", "EDIT"))).toEqual({ proofValid: false, signerMismatch: true });
  authorities.push(chain.installed);
  expect(await read(text)).toEqual({ proofValid: false, signerMismatch: true });
});

it("omits only SCV exclusions and their following delimiter without rewriting the directory", async () => {
  const chain = await barcodeChain();
  authorities.push(chain.installed);
  const text = await standardCard(chain);
  for (const card of [text, text.replace("TEST", "EDIT")]) {
    const result = await read(card);
    expect(result.proofValid).toBe(true);
    expect(result.fields.map(item => item.id)).toEqual(["DAC", "DCS", "DAQ", "ZVA"]);
    expect(result.unsigned.map(item => item.id)).toEqual(["DCF"]);
    expect(result.review.map(item => item.id)).toEqual(["DCS", "DAC", "DAQ"]);
  }
  for (const card of [text.replace("JOHN", "JANE"), text.replace("SCVDAC,DCS", "SCVDCS,DAC"),
    text.replace("ZVA01", "ZVA02")]) expect((await read(card)).fields).toBeUndefined();
  const blank = "0".repeat(80);
  const id = barcode("636000", ["IDDAQTEST\nSCVDAQ;DBB,ZVA\nSIG" + blank + "\nDBB01202000\r", "ZVZVA01\r"]);
  const signature = await chain.sign(id.replace("DBB01202000\r", "").replace("ZVA01\r", ""));
  expect((await read(id.replace(blank, () => signature))).fields.map(item => item.id)).toEqual(["DAQ"]);
});

it("fails closed on mixed signatures, misplaced fields, ambiguous coverage and the old DER form", async () => {
  const sig = "SIG" + pack85(new Uint8Array(64).fill(77));
  const dl = "DLDACJOHN\nDCSSMITH\n";
  const scv = "SCVDAC;DCS\n";
  for (const value of ["SCVDAC;DCS,DCS", "SCVDAC;", "SCVDAC;XXX", "SCVDAC,DCS;DCS", "SCVDAC;SCV,DCS",
    "SCV;DAC,DCS", "SCVDAC;DCS,SIG", "SCVDAC;DCS;", "SCVDAC,DCS", "SCVDAC,,DCS;"]) {
    await expect(read(barcode("636000", [dl + value + "\n" + sig + "\r"]))).rejects.toThrow();
  }
  for (const files of [[dl + scv + "DAJVA\r"], [dl + sig + "\n" + sig + "\r"],
    [dl + sig + "\r", "ZZZZAfoo\r"], [dl + sig + "\r", "ZVZVA" + "!".repeat(90) + "\r"],
    ["DLDACJOHN\r", "ZV" + sig + "\r"], [dl + sig + "!!!!!!!!\r"], [dl + sig + "\nDACJANE\r"]]) {
    await expect(read(barcode("636000", files))).rejects.toThrow();
  }
  await expect(read(barcode("636000", [dl + sig + "\r"], "11"))).rejects.toThrow();
});

it("requires a current barcode-only signing certificate, correct authority and correct region", async () => {
  const pair = await barcodeChain();
  const pending = await read(await standardCard(pair));
  for (const options of [{ critical: true }, { purpose: "1.0.18013.5.1.2" }, { wrongUsage: true },
    { expires: "2026-05-01" }, { expires: "2032-01-01" }, { region: "US-NY" },
    { otherRegion: "US-NY" }, { wrongAuthority: true }]) {
    const invalid = await barcodeChain(options);
    await expect(pending.checkCertificates(certFiles(invalid.installed))).rejects.toThrow();
  }
  const other = await barcodeChain();
  const [signer, root] = certFiles(pair.installed);
  for (const files of [[signer], [root, root], [signer, certFiles(other.installed)[1]],
    [signer, new File([new Uint8Array(24577)], "big.pem")]]) {
    await expect(pending.checkCertificates(files)).rejects.toThrow();
  }
  expect(await pending.checkCertificates(certFiles(other.installed))).toBeNull();
});

it("blocks a revoked signer even when its saved CRL is expired", async () => {
  const chain = await barcodeChain();
  const row = chain.installed;
  const issuerSha256 = createHash("sha256").update(Buffer.from(row.root, "base64")).digest("hex");
  vi.spyOn(mobileTrust, "signerLists", "get").mockReturnValue([
    { issuerSha256, nextUpdate: "2026-10-01", thisUpdate: "2026-09-01", serials: ["690e3e297b543521"] },
  ]);
  authorities.push(row);
  expect(await read(await standardCard(chain))).toEqual({ proofValid: false, revokedSigner: true });
});

it("pins the independently published public keys to the intended issuer and field", () => {
  const reviewed = [
    ["636000", "VA", "ZVA", "0022a57ed45e11986181133e390ffad1c709b184a35f47ef6aeefcec6b74c73c"],
    ["636001", "NY", "ZNB", "d9c002e341d5a8b68544c35634763ed70567c533080ee7936438ad5b7379d459"],
    ["636004", "NC", "ZND", "88370ec6e02e2f398b84c0ed622ba73910de81341ffb4062c362eb831a54d333"],
  ];
  // A locally recovered point must never silently expand the published verifier set.
  expect(Object.keys(published.recoveredKeys).sort()).toEqual(reviewed.map(([iin]) => iin));
  for (const [iin, state, field, hash] of reviewed) {
    const key = published.recoveredKeys[iin];
    expect(key).toMatchObject({ state, field });
    expect(createHash("sha256").update(Buffer.from(key.point, "hex")).digest("hex")).toBe(hash);
  }
});

it("keeps Virginia court codes eligible for unsigned comparison and rejects damaged or misplaced signatures", async () => {
  const dl = "DLDAJVA\nDAQF987654321\r";
  expect(await read(barcode("636000", [dl, "ZVZVA01\r"], "10"))).toMatchObject({ noCredential: true });
  for (const data of [[dl, "ZVZVA\r"], [dl, "ZVZVAtruncated\r"], [dl, "ZNZVA" + "!".repeat(88) + "\r"],
    [dl.slice(0, -1) + "\nZVA" + "!".repeat(88) + "\r"]]) {
    await expect(read(barcode("636000", data, "10"))).rejects.toThrow();
  }
});

it("signs Latin-1 barcode characters as UTF-8 for v12 and rejects invalid scalars even without a key", async () => {
  const chain = await barcodeChain();
  const blank = "0".repeat(80);
  const text = barcode("636000", ["IDDCSMUÑOZ\nSIG" + blank + "\r"]);
  for (const scalar of [0, 255]) {
    const invalid = pack85(new Uint8Array(64).fill(scalar));
    await expect(read(text.replace(blank, () => invalid))).rejects.toThrow();
  }
  authorities.push(chain.installed);
  const signature = await chain.sign(text);
  const signed = text.replace(blank, () => signature);
  expect((await read(signed)).fields[0].value).toBe("MUÑOZ");
  expect((await read(signed.replace("Ñ", "N"))).proofValid).toBe(false);
  const conflicting = barcode("636000", ["IDDCGCAN\nSIG" + blank + "\r"]);
  const wrongCountry = await chain.sign(conflicting);
  await expect(read(conflicting.replace(blank, () => wrongCountry))).rejects.toThrow();
});

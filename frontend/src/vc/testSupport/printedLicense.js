import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { BitString, Integer, OctetString, PrintableString } from "asn1js";
import { AltName, AttributeTypeAndValue, AuthorityKeyIdentifier, BasicConstraints, Certificate, CRLDistributionPoints,
  DistributionPoint, Extension, ExtKeyUsage, GeneralName, RelativeDistinguishedNames } from "pkijs";

export function pack85(bytes) {
  const text = [];
  for (let i = 0; i < bytes.length; i += 4) {
    let word = 0;
    for (let j = 0; j < 4; j++) word = word * 256 + (bytes[i + j] || 0);
    const group = [];
    for (let j = 0; j < 5; j++) {
      group.unshift(String.fromCharCode(33 + word % 85));
      word = Math.floor(word / 85);
    }
    text.push(...group.slice(0, Math.min(5, bytes.length - i + 1)));
  }
  return text.join("");
}

export function barcode(iin, subfiles, version = "12", shift = 0) {
  const number = n => String(n).padStart(4, "0");
  let start = 21 + subfiles.length * 10 + shift;
  const directory = subfiles.map(file => {
    const entry = file.slice(0, 2) + number(start) + number(file.length);
    start += file.length;
    return entry;
  });
  return "@\n\x1e\rANSI " + iin + version + "00" + String(subfiles.length).padStart(2, "0") +
    directory.join("") + subfiles.join("");
}

export function legacyCard(iin, { state, field }, { shift = 0, size = 88, prefix = "" } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const point = (Buffer.from(y, "base64url")[31] & 1 ? "03" : "02") + Buffer.from(x, "base64url").toString("hex");
  const placeholder = "0".repeat(size);
  const text = barcode(iin, ["DL" + prefix + "DACJOHN\nDCSSMITH\nDAJ" + state + "\nDAQF987654321\r",
    field.slice(0, 2) + field + placeholder + "\r"], "10", shift);
  for (let i = 0; i < 128; i++) {
    const signature = pack85(sign("sha256", Buffer.from(text), privateKey));
    if (signature.length === size) return { text: text.replace(placeholder, () => signature), point };
  }
  throw Error("Could not generate the requested DER length");
}

function name(label, region) {
  return new RelativeDistinguishedNames({ typesAndValues: [
    ["2.5.4.3", label], ["2.5.4.6", "US"], ["2.5.4.8", region],
  ].map(([type, value]) => new AttributeTypeAndValue({ type, value: new PrintableString({ value }) })) });
}

const extension = (extnID, value, critical = false) =>
  new Extension({ extnID, critical, extnValue: value.toBER() });
const uri = value => new GeneralName({ type: 6, value });
const certificate = cert => Buffer.from(cert.toSchema().toBER()).toString("base64");

export async function barcodeChain({ purpose = "1.3.6.1.4.1.66845.3", critical = false, region = "US-VA",
  otherRegion = region, wrongAuthority = false, expires = "2028-01-01", wrongUsage = false } = {}) {
  const key = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const root = new Certificate(), leaf = new Certificate();
  const authority = await key(), signer = await key();
  root.subject = root.issuer = leaf.issuer = name("Fictional root", region);
  leaf.subject = name("Fictional signer", otherRegion);
  let authorityId;
  for (const cert of [root, leaf]) {
    const isRoot = cert === root;
    cert.version = 2;
    cert.serialNumber = new Integer({ valueHex: Uint8Array.of(105, 14, 62, 41, 123, 84, 53, isRoot ? 17 : 33) });
    cert.notBefore.value = new Date("2026-01-01");
    cert.notAfter.value = new Date(isRoot ? "2036-01-01" : expires);
    await cert.subjectPublicKeyInfo.importKey(isRoot ? authority.publicKey : signer.publicKey);
    const ski = new OctetString({ valueHex: createHash("sha1").update(cert.subjectPublicKeyInfo.subjectPublicKey.valueBlock.valueHexView).digest() });
    if (isRoot) authorityId = ski;
    cert.extensions = [
      extension("2.5.29.14", ski),
      extension("2.5.29.15", new BitString({ unusedBits: isRoot ? 1 : 7,
        valueHex: Uint8Array.of(isRoot || wrongUsage ? 6 : 128) }), true),
      extension("2.5.29.31", new CRLDistributionPoints({ distributionPoints: [
        new DistributionPoint({ distributionPoint: [uri("https://fictional.example/signer.crl")] }),
      ] }).toSchema()),
      ...(isRoot ? [
        extension("2.5.29.19", new BasicConstraints({ cA: true, pathLenConstraint: 0 }).toSchema(), true),
        extension("2.5.29.18", new AltName({ altNames: [uri("https://fictional.example/")] }).toSchema()),
      ] : [
        extension("2.5.29.35", new AuthorityKeyIdentifier({ keyIdentifier: wrongAuthority ? ski : authorityId }).toSchema()),
        extension("2.5.29.37", new ExtKeyUsage({ keyPurposes: [purpose] }).toSchema(), critical),
      ]),
    ];
    await cert.sign(authority.privateKey, "SHA-256");
  }
  const installed = { iin: "636000", jurisdiction: region, issuer: "Fictional licensing office",
    root: certificate(root), signer: certificate(leaf) };
  return { installed, sign: async message => pack85(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, signer.privateKey, Buffer.from(message)))) };
}

export async function standardCard(chain, partial = true) {
  const placeholder = "0".repeat(80);
  const scv = partial ? "SCVDAC,DCS,DAQ,ZVA;DCF\n" : "";
  const text = barcode("636000", [
    "DLDACJOHN\nDCSSMITH\nDAQF987654321\nDCFTEST\n" + scv + "SIG" + placeholder + "\r",
    "ZVZVA01\r",
  ]);
  const signature = await chain.sign(partial ? text.replace("DCFTEST\n", "") : text);
  return text.replace(placeholder, () => signature);
}

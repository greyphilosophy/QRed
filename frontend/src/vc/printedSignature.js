import { bytesToHex, hexToBytes, sha256, utf8 } from "../byteCodec.js";
import { licenseField, licenseFrontFields, readFields, requireLicense as check } from "./aamva.js";
import { signatureBytes } from "./barcodeSignatureBytes.js";
import { recoveredKeys } from "./barcodeKeys.js";

const credentialType = "AamvaDriversLicenseScannableInformation";
const algorithm = { name: "ECDSA", hash: "SHA-256" };

function coverage(value, ids) {
  if (value === undefined) return new Set();
  const parts = value.split(";");
  check(parts.length === 2);
  const [signed, unsigned] = parts.map(part => part ? part.split(",") : []);
  const declared = new Set([...signed, ...unsigned]);
  check(declared.size === signed.length + unsigned.length);
  for (const special of ["SIG", "SCV"]) {
    check(!unsigned.includes(special));
    declared.delete(special);
  }
  check(declared.size === ids.size && [...ids].every(id => declared.has(id)));
  return new Set(unsigned);
}

// AAMVA B.6.2.1–2. Keep the original directory, subfile order and field delimiters.
function canonicalPayload(text, files, signature, unsigned) {
  let raw = text.slice(0, 21 + files.size * 10);
  for (const [type, contents] of files) {
    raw += type;
    if (contents.startsWith("\n")) raw += "\n";
    const rows = contents.replace(/^\n/, "").split("\n");
    for (const [index, row] of rows.entries()) {
      const id = row.slice(0, 3);
      if (unsigned.has(id)) continue;
      raw += id === signature ? id + "0".repeat(row.length - 3) : row;
      raw += index === rows.length - 1 ? "\r" : "\n";
    }
  }
  return signature === "SIG" ? utf8.encode(raw) : Uint8Array.from(raw, c => c.charCodeAt(0));
}

function signedPayload(text, card, signature) {
  const { files, optical } = card;
  const values = new Map();
  for (const [type, contents] of files) {
    const main = type === "DL" || type === "ID";
    check(main || /^Z[A-Z]$/.test(type));
    for (const [id, value] of main ? optical : readFields(contents.replace(/^\n/, ""), true)) {
      check(!values.has(id) && (main ? !id.startsWith("Z") : id.startsWith(type)));
      values.set(id, value);
    }
  }
  const encoded = values.get(signature);
  const standard = signature === "SIG";
  check(encoded && (standard ? encoded.length === 80 : !values.has("SCV")));
  values.delete(signature);
  values.delete("SCV");
  const excluded = coverage(optical.get("SCV"), new Set(values.keys()));
  const message = canonicalPayload(text, files, signature, excluded);
  const sig = signatureBytes(encoded, standard);
  return { message, sig, values, excluded };
}

export function recoveryPayload(text, card, field) {
  check(/^Z[A-Z]{2}$/.test(field) && !card.optical.has("SIG") && !card.optical.has("SCV"));
  check(!card.files.has("ZZ") && !card.files.get("ZC")?.split("\n").some(row => row.startsWith("ZCE")));
  const { message, sig } = signedPayload(text, card, field);
  return { message, sig };
}

function signedData(text, card, signature) {
  const { message, sig, values, excluded } = signedPayload(text, card, signature);
  const fields = [], unsigned = [];
  const review = licenseFrontFields(card.optical).filter(field => !excluded.has(field.id));
  for (const [id, value] of values) {
    (excluded.has(id) ? unsigned : fields).push(licenseField(id, value));
  }
  check(fields.length > 0);
  return { matches: key => crypto.subtle.verify(algorithm, key, sig, message), fields, unsigned, review };
}

function result(info, data) {
  const { fields, unsigned, review } = data;
  return { ...info, proofValid: true, fields, unsigned, review, credentialType, status: "unavailable" };
}

async function verifyRecovered(text, card, profile) {
  const data = signedData(text, card, profile.field);
  const point = hexToBytes(profile.point, 33);
  const key = await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!await data.matches(key)) return { proofValid: false, recoveredMismatch: true };
  return result({ printed: "recovered", issuer: profile.name, issuerTrusted: false,
    keyId: bytesToHex(await sha256(point)) }, data);
}

async function verifyStandard(text, card, iin) {
  check(text.slice(15, 17) === "12" && !card.shifted);
  const data = signedData(text, card, "SIG");
  const { verifyBarcodeChain } = await import("./barcodeCertificates.js");
  const verify = async files => {
    const signer = await verifyBarcodeChain(iin, data.matches, files);
    if (!signer) return null;
    if (signer.mismatch) return { proofValid: false, signerMismatch: true };
    if (signer.revoked) return { proofValid: false, revokedSigner: true };
    const country = data.fields.find(field => field.id === "DCG")?.value;
    if (country) check(({ USA: "US", CAN: "CA" })[country] === signer.region.slice(0, 2));
    return result({ ...signer, printed: "aamva" }, data);
  };
  return await verify() ?? { printed: "aamva", proofValid: null, iin, checkCertificates: verify, credentialType };
}

export function printedSignature(text, card) {
  const { optical, files } = card;
  const iin = text.slice(9, 15);
  const profile = recoveredKeys[iin];
  const standard = optical.has("SIG") || optical.has("SCV");
  const markers = new Map(Object.values(recoveredKeys).map(key => [key.field, key]));
  let candidate;
  for (const [type, contents] of files) {
    for (const row of contents.split("\n")) {
      const id = row.slice(0, 3);
      if (id === "SIG" || id === "SCV") check(type === "DL" || type === "ID");
      const key = markers.get(id);
      if (!key || (row.length < 80 && (standard || key !== profile || /^ZVA[0-9]{2}$/.test(row)))) continue;
      check(!candidate && key === profile && type === id.slice(0, 2));
      candidate = key;
    }
  }
  if (!standard && !candidate) return null;
  check(!files.has("ZZ") && !files.get("ZC")?.split("\n").some(row => row.startsWith("ZCE")));
  if (standard) {
    check(!candidate && optical.has("SIG") && iin !== "636014");
    return verifyStandard(text, card, iin);
  }
  check(!files.has("ZC"));
  return verifyRecovered(text, card, candidate);
}

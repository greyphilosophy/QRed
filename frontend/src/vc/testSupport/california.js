import { Buffer } from "node:buffer";
import { createHash, sign } from "node:crypto";
import { encode } from "@digitalbazaar/cborld";
import { contexts } from "@digitalbazaar/credentials-context";
import { createCryptosuite } from "@digitalbazaar/ecdsa-xi-2023-cryptosuite";
import { encode as base58 } from "base58-universal";
import barcodeContext from "../barcodesContext.json";
import { caIssuer, caMethod, caBases } from "../california.js";
import { signCredential } from "./barcode.js";
import { gzipSync } from "node:zlib";

export function card(encoded, date = "09292025") {
  const dl = "DLDACAVERY\nDCSEXAMPLE\nDAQTEST1234\nDBA01302030\nDAJCA\nDBD" + date + "\r";
  const zc = encoded === undefined ? "" : "ZCZCABLU\nZCE" + encoded + "\r";
  const size = s => String(s.length).padStart(4, "0");
  const header = "@\n\x1e\rANSI 6360141001";
  if (!zc) return header + "01DL0031" + size(dl) + dl;
  return header + "02DL0041" + size(dl) + "ZC" + String(41 + dl.length).padStart(4, "0") + size(zc) + dl + zc;
}

const vc = "https://www.w3.org/ns/credentials/v2", bc = "https://w3id.org/vc-barcodes/v1";
const documentLoader = async url => ({ contextUrl: null, documentUrl: url, document: url === vc ? contexts.get(vc) : barcodeContext });
const typeTableLoader = () => new Map([
  ["context", new Map([[vc, 1], [bc, 2]])],
  ["url", new Map([[caIssuer, 1], [caBases[0], 2], [caMethod, 5]])],
  ["https://w3id.org/security#cryptosuiteString", new Map([["ecdsa-xi-2023", 1]])],
]);

export async function signedCard(signer, changes = {}) {
  const document = { "@context": [vc, bc], type: ["VerifiableCredential", "OpticalBarcodeCredential"], issuer: caIssuer,
    credentialSubject: { type: "AamvaDriversLicenseScannableInformation", protectedComponentIndex: "uikAg" },
    credentialStatus: { type: "TerseBitstringStatusListEntry", terseStatusListBaseUrl: caBases[0],
      terseStatusListIndex: 3866524935 }, ...changes };
  const proof = { type: "DataIntegrityProof", cryptosuite: "ecdsa-xi-2023", proofPurpose: "assertionMethod",
    verificationMethod: caMethod };
  const canonical = "DACAVERY\nDAJCA\nDAQTEST1234\nDBA01302030\nDCSEXAMPLE\n";
  const suite = createCryptosuite({ extraInformation: createHash("sha256").update(canonical).digest() });
  const message = await suite.createVerifyData({ cryptosuite: suite, document, proof, documentLoader });
  proof.proofValue = "z" + base58(sign("sha256", message, { key: signer.privateKey, dsaEncoding: "ieee-p1363" }));
  const bytes = await encode({ jsonldDocument: { ...document, proof }, registryEntryId: 31000000, documentLoader, typeTableLoader });
  return card(Buffer.from(bytes).toString("base64"));
}

export function revocations(signer, { time = Date.now() - 1000, index = 41319687, length = 2 ** 23,
  id = caBases[0] + "/revocation/57" } = {}) {
  const bits = new Uint8Array(length);
  if (index !== null) bits[index >>> 3] |= 128 >> (index % 8);
  const created = new Date(time).toISOString();
  return signCredential(signer, { "@context": [vc], type: ["VerifiableCredential", "BitstringStatusListCredential"],
    issuer: caIssuer, id, validFrom: created, name: "Test", description: "Fictional revocations",
    credentialSubject: { id: id + "#list", type: "BitstringStatusList",
      statusPurpose: "revocation", encodedList: "u" + gzipSync(bits).toString("base64url") } },
  { type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019", proofPurpose: "assertionMethod", created });
}

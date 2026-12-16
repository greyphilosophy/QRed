import { Buffer } from "node:buffer";
import { generateKeyPairSync, sign } from "node:crypto";
import { encode } from "@digitalbazaar/cborld";
import { cryptosuite } from "@digitalbazaar/ecdsa-rdfc-2019-cryptosuite";
import { encode as base58 } from "base58-universal";
import { digest } from "../../verifier/testSupport/sealingOcrTrace.js";
import { documentLoader } from "../credentialBarcode.js";

export function base45(bytes) {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
  let text = "VC1-R";
  for (let i = 0; i < bytes.length; i += 2) {
    const pair = i + 1 < bytes.length;
    let value = pair ? bytes[i] * 256 + bytes[i + 1] : bytes[i];
    for (let n = 0; n < (pair ? 3 : 2); ++n) {
      text += alphabet[value % 45];
      value = Math.floor(value / 45);
    }
  }
  return text;
}

export async function barcode(jsonldDocument) {
  return base45(await encode({ jsonldDocument, documentLoader, registryEntryId: 1 }));
}

export const dates = { effectiveAt: "2026-01-01T00:00:00Z", expiresAt: "2028-01-01T00:00:00Z" };

export function disposableKey(id) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const publicKeyMultibase = "z" + base58(Uint8Array.of(0x80, 0x24, 2 | (Buffer.from(y, "base64url").at(-1) & 1),
    ...Buffer.from(x, "base64url")));
  return { privateKey, key: { id: id ?? "did:key:" + publicKeyMultibase, publicKeyMultibase, ...dates, state: "active" } };
}

export async function signCredential({ key, privateKey }, document, proof) {
  proof.verificationMethod = key.id;
  const config = { "@context": document["@context"], ...proof };
  delete config.proofValue;
  const hash = async value => digest(await cryptosuite.canonize(value, { documentLoader }));
  const message = Buffer.from(await hash(config) + await hash(document), "hex");
  proof.proofValue = "z" + base58(sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }));
  return { ...document, proof };
}

export async function signDocument(signer, document, proof) {
  return barcode(await signCredential(signer, document, proof));
}

const permitTerms = { familyName: "https://schema.org/familyName", permitCode: "https://example.org/permitCode",
  holder: "https://example.org/holder", agent: "https://example.org/agent" };

export function paperBarcode(signer = disposableKey(), credentialSubject = { familyName: "Doe", permitCode: "A123" }, terms = permitTerms) {
  const created = "2026-01-01T00:00:00Z";
  return signDocument(signer, {
    "@context": ["https://www.w3.org/ns/credentials/v2", terms],
    type: ["VerifiableCredential", "https://example.org/PermitCredential"],
    issuer: "https://hospital.example/issuer", validFrom: created, credentialSubject,
  }, { type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019", proofPurpose: "assertionMethod", created });
}

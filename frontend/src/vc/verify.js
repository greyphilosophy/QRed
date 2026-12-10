import { cryptosuite } from "@digitalbazaar/ecdsa-rdfc-2019-cryptosuite";
import { decode as fromBase58 } from "base58-universal";
import { decodeBarcode, documentLoader, requireContexts } from "./credentialBarcode.js";
import { readBirthProfile } from "./birthProfile.js";
import trustedIssuers from "./trustedBirthIssuers.json" with { type: "json" };

async function checkProof({ proof, ...document }) {
  const id = proof.verificationMethod;
  const publicKeyMultibase = id.slice("did:key:".length);
  const key = fromBase58(publicKeyMultibase.slice(1));
  const signature = fromBase58(proof.proofValue.slice(1));
  if (key.length !== 35 || key[0] !== 0x80 || key[1] !== 0x24 ||
      (key[2] !== 2 && key[2] !== 3) || signature.length !== 64) return false;
  const verificationMethod = { type: "Multikey", id, controller: id, publicKeyMultibase };
  const verifier = await cryptosuite.createVerifier({ verificationMethod });
  const data = await cryptosuite.createVerifyData({
    cryptosuite, verificationMethod, document, proof, documentLoader,
    dataIntegrityProof: { ensureSuiteContext: requireContexts },
  });
  return verifier.verify({ data, signature });
}

export async function verifyBirthCredential(text) {
  const credential = await decodeBarcode(text);
  const { fields, from, created, until } = readBirthProfile(credential);
  if (!await checkProof(credential)) return { proofValid: false };
  const { issuer, proof: { verificationMethod: keyId } } = credential;
  const now = Date.now();
  const notYetValid = now < from || now < created;
  const expired = now >= until;
  const issuerTrusted = !notYetValid && !expired &&
    trustedIssuers.some(entry => entry.issuer === issuer && entry.keyId === keyId);
  return { proofValid: true, issuerTrusted, status: "unavailable", issuer, keyId, notYetValid, expired, fields };
}

import { cryptosuite } from "@digitalbazaar/ecdsa-rdfc-2019-cryptosuite";
import { decode as fromBase58 } from "base58-universal";
import { decodeBarcode, documentLoader, requireContexts } from "./credentialBarcode.js";
import { readBirthProfile } from "./birthProfile.js";
import { getRegistrySnapshot } from "../registry/sync.js";
import { assessIssuer } from "./authorization.js";

async function checkProof({ proof, ...document }, publicKeyMultibase) {
  const id = proof.verificationMethod;
  const key = fromBase58(publicKeyMultibase.slice(1));
  const signature = fromBase58(proof.proofValue.slice(1));
  if (key.length !== 35 || key[0] !== 0x80 || key[1] !== 0x24 ||
      (key[2] !== 2 && key[2] !== 3) || signature.length !== 64) return false;
  const verificationMethod = { type: "Multikey", id, controller: id.split("#")[0], publicKeyMultibase };
  const verifier = await cryptosuite.createVerifier({ verificationMethod });
  const data = await cryptosuite.createVerifyData({
    cryptosuite, verificationMethod, document, proof, documentLoader,
    dataIntegrityProof: { ensureSuiteContext: requireContexts },
  });
  return verifier.verify({ data, signature });
}

export async function verifyBirthCredential(text, snapshot = getRegistrySnapshot()) {
  const credential = await decodeBarcode(text);
  const profile = readBirthProfile(credential);
  const { issuer, proof: { verificationMethod: keyId } } = credential;
  const publicKeyMultibase = keyId.startsWith("did:key:") ? keyId.slice("did:key:".length) :
    snapshot?.issuers.find(entry => entry.id === issuer)?.keys.find(key => key.id === keyId)?.publicKeyMultibase;
  if (!publicKeyMultibase) return { proofValid: null, issuer, keyId };
  if (!await checkProof(credential, publicKeyMultibase)) return { proofValid: false };
  const now = Date.now();
  const notYetValid = now < profile.from || now < profile.created;
  const expired = now >= profile.until;
  const result = { proofValid: true, status: "unavailable", issuer, keyId, publicKeyMultibase,
    credentialType: credential.type[1], notYetValid, expired, ...profile };
  return { ...result, ...assessIssuer(result, snapshot, now) };
}

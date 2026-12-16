import { cryptosuite } from "@digitalbazaar/ecdsa-rdfc-2019-cryptosuite";
import { decode as fromBase58 } from "base58-universal";
import { documentLoader, requireContexts } from "./credentialBarcode.js";

export async function checkProof({ proof, ...document }, publicKeyMultibase, {
  suite = cryptosuite, loader = documentLoader, ensureSuiteContext = requireContexts,
} = {}) {
  const id = proof.verificationMethod;
  const key = fromBase58(publicKeyMultibase.slice(1));
  const signature = fromBase58(proof.proofValue.slice(1));
  if (key.length !== 35 || key[0] !== 0x80 || key[1] !== 0x24 ||
      (key[2] !== 2 && key[2] !== 3) || signature.length !== 64) return false;
  const verificationMethod = { type: "Multikey", id, controller: id.split("#")[0], publicKeyMultibase };
  const verifier = await suite.createVerifier({ verificationMethod });
  const data = await suite.createVerifyData({
    cryptosuite: suite, verificationMethod, document, proof, documentLoader: loader,
    dataIntegrityProof: { ensureSuiteContext },
  });
  return verifier.verify({ data, signature });
}

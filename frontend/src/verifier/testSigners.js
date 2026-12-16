// Public example keys and SHA-256 digests of DER certificates from tests/fixtures.
// These identifiers can only add a warning. They grant no trust.
const sampleKeys = new Set([
  "zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR", // W3C birth Example 1
  "zDnaeWjKfs1ob9QcgasjYSPEMkwq31hmvSAWPVAgnrt1e9GKj", // W3C license Figure 6
]);

export const annexDSigner = "b79798ebbc0cafb406683b60a75ad78df735bc3535e31151db0e2dfc4bb98d3b";
const sampleBarcodeSigner = "917f7b74053e3e7352e59e3659109aab5b4c71bfa84d3f80d35faeefd6fa07e0";
const sampleBarcodeRoot = "4ab0e475a48313ce9e0df18e464ee49e83c3fa8fe4b126079eb151db6eeaba67";

export function isExampleCredential(result) {
  return result?.proofValid === true && (sampleKeys.has(result.publicKeyMultibase) ||
    (result.printed === "aamva" && (result.keyId === sampleBarcodeSigner || result.rootDigest === sampleBarcodeRoot)));
}

export function isExampleSeal(key) {
  return key?.trim().replace(/=+$/, "") === "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
}

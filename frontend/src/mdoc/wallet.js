import { encode } from "cborg";
import { calculateJwkThumbprint, compactDecrypt } from "jose";
import { decodeBase64Url, encodeBase64Url, sha256, strictUtf8 } from "../byteCodec.js";
import { MAX_MDOC_BYTES, verifyMdoc } from "./verify.js";

const protocol = "openid4vp-v1-unsigned";
const namespace = "org.iso.18013.5.1";
const docType = namespace + ".mDL";

export function supportsMdocWallet() {
  return Boolean(globalThis.isSecureContext && globalThis.navigator?.credentials?.get &&
    globalThis.DigitalCredential &&
    (typeof DigitalCredential.userAgentAllowsProtocol !== "function" || DigitalCredential.userAgentAllowsProtocol(protocol)));
}

export async function dcApiSessionTranscript(origin, nonce, publicJwk) {
  const thumbprint = decodeBase64Url(await calculateJwkThumbprint(publicJwk, "sha256"));
  const hash = await sha256(encode([origin, nonce, thumbprint]));
  return encode([null, null, ["OpenID4VPDCAPIHandover", hash]]);
}

export async function requestMdocAgeProof({ signal, ...verifierOptions } = {}) {
  if (!supportsMdocWallet()) throw new Error("Wallet presentations are unavailable in this browser.");
  const origin = globalThis.location.origin;
  const nonce = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits", "deriveKey"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", publicKey);
  const encryptionJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, alg: "ECDH-ES", use: "enc", kid: "response" };
  const sessionTranscript = await dcApiSessionTranscript(origin, nonce, encryptionJwk);
  const data = {
    response_type: "vp_token",
    response_mode: "dc_api.jwt",
    nonce,
    dcql_query: {
      credentials: [{
        id: "age",
        format: "mso_mdoc",
        meta: { doctype_value: docType },
        claims: [{ path: [namespace, "age_over_18"], intent_to_retain: false }],
      }],
    },
    client_metadata: {
      jwks: { keys: [encryptionJwk] },
      encrypted_response_enc_values_supported: ["A128GCM"],
      vp_formats_supported: { mso_mdoc: { issuerauth_alg_values: [-7], deviceauth_alg_values: [-7] } },
    },
  };
  signal?.throwIfAborted();
  const credential = await navigator.credentials.get({ digital: { requests: [{ protocol, data }] }, signal });
  const jwe = credential?.data?.response;
  // A compact JWE wraps JSON containing base64url CBOR. Allow space for both encodings and headers.
  if (credential?.protocol !== protocol || typeof jwe !== "string" || jwe.length > MAX_MDOC_BYTES * 2 + 8192) {
    throw new Error("Invalid encrypted wallet response.");
  }
  const { plaintext, protectedHeader } = await compactDecrypt(jwe, privateKey, {
    keyManagementAlgorithms: ["ECDH-ES"], contentEncryptionAlgorithms: ["A128GCM"],
  });
  if (protectedHeader.kid !== encryptionJwk.kid) throw new Error("Unexpected wallet encryption key.");
  const { vp_token: presentations } = JSON.parse(strictUtf8.decode(plaintext));
  if (!presentations || Object.keys(presentations).length !== 1 || !Array.isArray(presentations.age) ||
      presentations.age.length !== 1 || typeof presentations.age[0] !== "string" ||
      presentations.age[0].length > Math.ceil(MAX_MDOC_BYTES * 4 / 3) || !/^[\w-]+$/.test(presentations.age[0])) {
    throw new Error("The wallet did not return the requested presentation.");
  }
  const result = await verifyMdoc(decodeBase64Url(presentations.age[0]), { ...verifierOptions, sessionTranscript });
  const [field] = result.fields;
  if (result.deviceAuthenticated !== true || result.docType !== docType || result.fields.length !== 1 ||
      field.namespace !== namespace || field.identifier !== "age_over_18" || typeof field.typedValue !== "boolean") {
    throw new Error("The wallet did not present the requested age claim.");
  }
  signal?.throwIfAborted();
  return result;
}

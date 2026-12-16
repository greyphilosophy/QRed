import { decodeFixedBase64 } from "../attestation.js";
import { bytesToHex, decodeBase64Url, encodeBase64Url, utf8 } from "../byteCodec.js";
import { registryConfig } from "../registry/config.js";
import { freshness, MAX_BYTES, registryPayload } from "../registry/protocol.js";
import { withLocalSigner } from "../signingKeys.js";
import authorities from "../trustedAuthorities.json" with { type: "json" };
import { sha256, verifyAsync } from "./module.js";

export const releaseBody = registryConfig ? import.meta.env?.QRED_REGISTRY_PAYLOAD : null;

function snapshot(body, minimumVersion, now) {
  if (!registryConfig || typeof body !== "string" || !body.length || body.length > MAX_BYTES ||
      !Number.isSafeInteger(minimumVersion) || minimumVersion < registryConfig.minimumVersion) {
    throw new Error("Invalid registry release");
  }
  const payload = decodeBase64Url(body);
  if (encodeBase64Url(payload) !== body) throw new Error("Invalid registry encoding");
  const list = registryPayload(payload, { authority: registryConfig.authority, minimumVersion }, now);
  if (freshness(list, now) === "expired") throw new Error("Expired registry");
  return { list, payload };
}

function signingInput(body, publicKey) {
  if (Object.values(authorities).includes(publicKey)) throw new Error("Use a dedicated registry key");
  const header = { alg: "Ed25519", typ: "qred-issuer-registry+jws", kid: publicKey };
  return utf8.encode(encodeBase64Url(utf8.encode(JSON.stringify(header))) + "." + body);
}

export async function authenticateRelease(body, { publicKey, minimumVersion }, signature, now = Date.now()) {
  const key = decodeFixedBase64(publicKey, 32);
  const { list, payload } = snapshot(body, minimumVersion, now);
  if (!await verifyAsync(decodeFixedBase64(signature, 64), signingInput(body, publicKey), key)) {
    throw new Error("Registry signature did not verify");
  }
  return { list, payloadSHA256: bytesToHex(await sha256(payload)) };
}

export async function reviewRelease(body) {
  const { list, payload } = snapshot(body, registryConfig.minimumVersion, Date.now());
  return { list, payloadSHA256: bytesToHex(await sha256(payload)) };
}

export async function signRelease(body, privateKey) {
  const { list } = snapshot(body, registryConfig.minimumVersion, Date.now());
  return withLocalSigner({ privateKey }, async ({ version, publicKey, sign }) => {
    if (version !== "3") throw new Error("Use an Ed25519 seed");
    const pin = { publicKey, minimumVersion: list.version };
    const signature = encodeBase64Url(await sign(signingInput(body, publicKey)));
    await authenticateRelease(body, pin, signature);
    return { pin, proof: { signature } };
  });
}

import { encode, Tagged } from "cborg";
import { concatenate } from "../byteCodec.js";
import { importAgreementKey, sessionKey } from "./sessionKeys.js";
import { readCbor } from "./cbor.js";

export async function verifyDevicePresentation({ deviceSigned, deviceKey, devicePublicKey, docType, sessionTranscript, readerPrivateKey }) {
  const namespaces = deviceSigned?.get("nameSpaces");
  const deviceAuth = deviceSigned?.get("deviceAuth");
  const mac = readerPrivateKey !== undefined && deviceAuth?.has("deviceMac");
  const signature = deviceAuth?.get(mac ? "deviceMac" : "deviceSignature");
  if (deviceAuth?.size !== 1 || !Array.isArray(signature) || signature.length !== 4 ||
      namespaces?.tag !== 24 || !(namespaces.value instanceof Uint8Array)) {
    throw new Error("A device proof and its authenticated namespaces are required.");
  }
  const [protectedBytes, unprotected, payload, sig] = signature;
  const headers = readCbor(protectedBytes);
  if (!(headers instanceof Map) || headers.size !== 1 || headers.get(1) !== (mac ? 5 : -7) ||
      !(unprotected instanceof Map) || unprotected.size !== 0 || payload !== null ||
      !(sig instanceof Uint8Array) || sig.length !== (mac ? 32 : 64)) {
    throw new Error("Unsupported wallet proof.");
  }
  const deviceClaims = readCbor(namespaces.value);
  if (!(deviceClaims instanceof Map) || deviceClaims.size !== 0) {
    throw new Error("Unexpected device-supplied claims.");
  }
  // Preserve the original DeviceNameSpacesBytes and the reader's independently encoded transcript.
  const authentication = concatenate([Uint8Array.of(0x84), encode("DeviceAuthentication"), sessionTranscript,
    encode(docType), namespaces.encoded]);
  const content = encode(new Tagged(24, authentication));
  if (mac) {
    const peer = await importAgreementKey(deviceKey);
    const key = await sessionKey(readerPrivateKey, peer, sessionTranscript, "EMacKey");
    return crypto.subtle.verify("HMAC", key, sig, encode(["MAC0", protectedBytes, new Uint8Array(), content]));
  }
  if (devicePublicKey?.algorithm.name !== "ECDSA" || devicePublicKey.algorithm.namedCurve !== "P-256" ||
      (deviceKey.has(3) && deviceKey.get(3) !== -7)) throw new Error("Unsupported wallet signing key.");
  const signingInput = encode(["Signature1", protectedBytes, new Uint8Array(), content]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, devicePublicKey, sig, signingInput);
}

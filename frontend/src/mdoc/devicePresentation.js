import { encode, Tagged } from "cborg";
import { concatenate } from "../byteCodec.js";
import { readCbor } from "./cbor.js";

export async function verifyDevicePresentation({ deviceSigned, deviceKey, devicePublicKey, docType, sessionTranscript }) {
  const namespaces = deviceSigned?.get("nameSpaces");
  const deviceAuth = deviceSigned?.get("deviceAuth");
  const signature = deviceAuth?.get("deviceSignature");
  if (deviceAuth?.size !== 1 || !Array.isArray(signature) || signature.length !== 4 ||
      namespaces?.tag !== 24 || !(namespaces.value instanceof Uint8Array)) {
    throw new Error("A device signature and its signed namespaces are required.");
  }
  const [protectedBytes, unprotected, payload, sig] = signature;
  const headers = readCbor(protectedBytes);
  if (!(headers instanceof Map) || headers.size !== 1 || headers.get(1) !== -7 ||
      !(unprotected instanceof Map) || unprotected.size !== 0 || payload !== null ||
      !(sig instanceof Uint8Array) || sig.length !== 64) {
    throw new Error("Unsupported wallet signature.");
  }
  const deviceClaims = readCbor(namespaces.value);
  if (!(deviceClaims instanceof Map) || deviceClaims.size !== 0) {
    throw new Error("Unexpected device-supplied claims.");
  }
  if (devicePublicKey?.algorithm.name !== "ECDSA" || devicePublicKey.algorithm.namedCurve !== "P-256" ||
      (deviceKey.has(3) && deviceKey.get(3) !== -7)) throw new Error("Unsupported wallet signing key.");
  // Preserve the original DeviceNameSpacesBytes and the reader's independently encoded transcript.
  const authentication = concatenate([Uint8Array.of(0x84), encode("DeviceAuthentication"), sessionTranscript,
    encode(docType), namespaces.encoded]);
  const signingInput = encode(["Signature1", protectedBytes, new Uint8Array(), encode(new Tagged(24, authentication))]);
  if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, devicePublicKey, sig, signingInput)) {
    throw new Error("Wallet signature did not match this presentation request.");
  }
  return true;
}

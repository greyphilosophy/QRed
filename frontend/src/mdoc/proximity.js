import { encode, Tagged } from "cborg";
import { bytesToHex, decodeBase64Url, encodeBase64Url } from "../byteCodec.js";
import { readCbor, requireMdoc as check } from "./cbor.js";
import { agreement, importAgreementKey, sessionKey } from "./sessionKeys.js";
import { paperClaims } from "./paperFields.js";
import { verifyMdoc } from "./verify.js";

const namespace = "org.iso.18013.5.1", docType = namespace + ".mDL";

function validUuid(uuid) {
  return uuid instanceof Uint8Array && uuid.length === 16 && (uuid[8] & 0xc0) === 0x80;
}

function serviceUuid(methods) {
  check(Array.isArray(methods) && methods.length > 0);
  let service;
  for (const method of methods) {
    check(Array.isArray(method) && method.length === 3);
    const [type, version, options] = method;
    if (type !== 2 || version !== 1) continue;
    check(options instanceof Map && typeof options.get(0) === "boolean" && typeof options.get(1) === "boolean");
    check(options.get(0) === options.has(10) && options.get(1) === options.has(11));
    if (options.get(1)) check(validUuid(options.get(11)));
    if (!options.get(0)) continue;
    check(!service && validUuid(options.get(10)));
    const hex = bytesToHex(options.get(10));
    check(!hex.endsWith("00001000800000805f9b34fb"));
    service = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  }
  check(service, "unsupported-ble");
  return service;
}

export async function readEngagement(uri) {
  check(typeof uri === "string" && uri.length <= 4096 && /^mdoc:[a-z0-9_-]+$/i.test(uri));
  const bytes = decodeBase64Url(uri.slice(5));
  check(encodeBase64Url(bytes) === uri.slice(5));
  const qr = readCbor(bytes);
  check(qr instanceof Map && [...qr.keys()].every(Number.isSafeInteger) && typeof qr.get(0) === "string" && /^1\.\d+$/.test(qr.get(0)));
  const security = qr.get(1);
  check(Array.isArray(security) && security.length === 2 && security[0] === 1 && security[1]?.tag === 24);
  const peer = await importAgreementKey(readCbor(security[1].value));
  return { bytes, peer, service: serviceUuid(qr.get(2)) };
}

// One request and one response per fresh key pair. Each direction starts at counter 1.
function cipher(direction) {
  const iv = new Uint8Array(12);
  iv[7] = direction;
  iv[11] = 1;
  return { name: "AES-GCM", iv };
}

export async function createProximitySession(engagement, selection) {
  const fields = new Set(selection);
  check(fields.size > 0 && fields.size === selection.length &&
    [...fields].every(id => paperClaims.some(([key]) => key === id)));
  const { privateKey, publicKey } = await crypto.subtle.generateKey(agreement, false, ["deriveBits"]);
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  const reader = new Map([[1, 2], [-1, 1], [-2, point.slice(1, 33)], [-3, point.slice(33)]]);
  const eReaderKey = new Tagged(24, encode(reader));
  const sessionTranscript = encode([new Tagged(24, engagement.bytes), eReaderKey, null]);
  const itemsRequest = new Tagged(24, encode({
    docType, nameSpaces: { [namespace]: new Map([...fields].map(id => [id, false])) },
  }));
  const request = encode({ version: "1.0", docRequests: [{ itemsRequest }] });
  const writer = await sessionKey(privateKey, engagement.peer, sessionTranscript, "SKReader");
  const data = new Uint8Array(await crypto.subtle.encrypt(cipher(0), writer, request));
  let used = false;
  return {
    message: encode({ eReaderKey, data }),
    async verify(bytes, { now, trustAnchors } = {}) {
      check(!used);
      used = true;
      const reply = readCbor(bytes);
      check(reply instanceof Map && [...reply.keys()].every(key => key === "status" || key === "data"));
      check(!reply.has("status") || reply.get("status") === 20, "session");
      const encrypted = reply.get("data");
      check(encrypted instanceof Uint8Array && encrypted.length > 16, "session");
      const key = await sessionKey(privateKey, engagement.peer, sessionTranscript, "SKDevice");
      const plaintext = await crypto.subtle.decrypt(cipher(1), key, encrypted);
      const result = await verifyMdoc(new Uint8Array(plaintext), { now, trustAnchors, sessionTranscript, readerPrivateKey: privateKey });
      check(result.deviceAuthenticated === true && result.docType === docType && result.fields.length === fields.size &&
        result.fields.every(field => field.namespace === namespace && fields.has(field.identifier) &&
          field.comparable !== false && field.typedValue === undefined), "disclosure");
      return result;
    },
  };
}

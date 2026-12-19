import { decode as decodeCborld, encode as encodeCborld } from "@digitalbazaar/cborld";
import { contexts } from "@digitalbazaar/credentials-context";
import { decode as decodeCbor } from "cborg";
import birthRecord from "./birthRecordContext.json" with { type: "json" };
import { BIRTH_RECORD, isBirthRecordContext, vitalContexts } from "./vitalRecords.js";
import { VC, paperTerms } from "./paperTerms.js";

const documents = new Map([[VC, contexts.get(VC)], ...vitalContexts, [BIRTH_RECORD, birthRecord]]);
const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const header = [0xd9, 0xcb, 0x1d, 0x82, 0x01]; // CBOR-LD 1.0, registry entry 1

function requireFormat(condition) {
  if (!condition) throw new Error("Unsupported credential encoding");
}

export async function documentLoader(url) {
  requireFormat(documents.has(url));
  return { contextUrl: null, documentUrl: url, document: documents.get(url) };
}

export function requireContexts({ document }) {
  const list = document["@context"];
  requireFormat(Array.isArray(list) && list[0] === VC && (isBirthRecordContext(list) ||
    (list.length === 2 && (vitalContexts.has(list[1]) || paperTerms(list[1])))));
}

export function barcodeBytes(text) {
  requireFormat(typeof text === "string" && text.length <= 4296 && text.startsWith("VC1-R"));
  const data = text.slice(5);
  requireFormat(data.length > 0 && data.length % 3 !== 1);
  const bytes = new Uint8Array(Math.floor(data.length * 2 / 3));
  let offset = 0;
  for (let i = 0; i < data.length; i += 3) {
    const pair = i + 2 < data.length;
    const a = alphabet.indexOf(data[i]), b = alphabet.indexOf(data[i + 1]);
    const c = pair ? alphabet.indexOf(data[i + 2]) : 0;
    const value = a + b * 45 + c * 2025;
    requireFormat(a >= 0 && b >= 0 && c >= 0 && value <= (pair ? 65535 : 255));
    if (pair) bytes[offset++] = value >>> 8;
    bytes[offset++] = value & 255;
  }
  return bytes;
}

function checkCompressedTerms(value, depth, terms, allowFlags) {
  requireFormat(depth <= 8);
  if (value instanceof Map) {
    if (value === terms) return;
    if (depth === 0 || !(terms instanceof Map)) requireFormat(value.size <= 16);
    for (const [key, child] of value) {
      requireFormat(Number.isInteger(key) && key >= (depth ? 2 : 1) && key <= 1023);
      requireFormat(!(key % 2 && value.has(key - 1)));
      checkCompressedTerms(child, depth + 1, terms, allowFlags);
    }
  } else if (Array.isArray(value)) {
    requireFormat(value.length <= 8);
    for (const child of value) checkCompressedTerms(child, depth + 1, terms, allowFlags);
  } else if (typeof value === "string") {
    requireFormat(value.length <= 256);
  } else {
    requireFormat(Number.isSafeInteger(value) || (value instanceof Uint8Array && value.length <= 96) ||
      (allowFlags && depth === 2 && typeof value === "boolean"));
  }
}

export async function decodeBarcode(text) {
  const cborldBytes = barcodeBytes(text);
  return decodeCompressed(cborldBytes, { prefix: header, documentLoader, registryEntryId: 1,
    validateContexts: value => requireContexts({ document: { "@context": value } }) });
}

export async function decodeCompressed(cborldBytes, { prefix, documentLoader, registryEntryId, typeTableLoader,
  validateContexts, compressedContexts = validateContexts }) {
  requireFormat(prefix.every((byte, i) => cborldBytes[i] === byte));
  const root = decodeCbor(cborldBytes.subarray(prefix.length), {
    strict: true, useMaps: true, rejectDuplicateMapKeys: true, allowIndefinite: false, allowBigInt: false,
  });
  requireFormat(root instanceof Map);
  compressedContexts(root.get(1));
  const list = registryEntryId === 1 ? root.get(1) : [];
  checkCompressedTerms(root, 0, list[1], isBirthRecordContext(list));
  const options = { documentLoader, typeTableLoader };
  const credential = await decodeCborld({ cborldBytes, ...options });
  validateContexts(credential["@context"]);
  const roundTrip = await encodeCborld({ jsonldDocument: credential, registryEntryId, ...options });
  requireFormat(roundTrip.length === cborldBytes.length && roundTrip.every((byte, i) => cborldBytes[i] === byte));
  return credential;
}

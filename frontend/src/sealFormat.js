import { sha256 as sha256Sync } from "@noble/hashes/sha2.js";
import { ED25519, recoveryBytes, requiresSeparateKey, isLocalSealVersion, isPageVersion, signatureAlgorithm, signatureBytes } from "./signatureProfile.js";
import { canPackSignatureHints, hasCompactHints, compactSignatureBytes, packSignatureHints, unpackSignatureHints } from "./signatureHintCodec.js";
import { decodeWalletHeader, encodeWalletHeader, pageRecordBytes, walletHeaderSize } from "./walletRecord.js";
import { isSealIdentifier, MAX_ISSUER_DID_BYTES } from "./registry/identifiers.js";
import { decodeIdentity, encodeIdentity } from "./identityCodec.js";
import { bytesToHex, concatenate, decodeBase64Url, encodeBase64Url, hexToBytes, signedContentBytes, strictUtf8, utf8 } from "./byteCodec.js";

export { bytesEqual, bytesToHex, concatenate, decodeBase64Url, encodeBase64Url, hexToBytes,
  sha256, signedContentBytes, strictUtf8, utf8 } from "./byteCodec.js";

// QRed local signatures and v4 account attestations share compact transport.
// URLs are a copy/paste representation only; the QR carries these raw bytes.
export const DEFAULT_BOOTSTRAP_URL = "https://qred.org/";
export const MAX_SEAL_TEXT_BYTES = 8 * 1024 * 1024;
export const MAX_COMPRESSED_BYTES = MAX_SEAL_TEXT_BYTES + 65536;
export const MAX_QR_PAYLOAD_BYTES = 2953;
export const CHUNK_HEADER_BYTES = 40;
export const ATTESTED_CHUNK_HEADER_BYTES = 24;
export const chunkHeaderBytes = version => version === "4" ? ATTESTED_CHUNK_HEADER_BYTES : CHUNK_HEADER_BYTES;
export const MAX_CHUNKS = 4096;
const MAGIC_BYTES = 4;
const KEY_IDENTIFIER_FLAG = 0x20;
const COMPACT_HINTS_FLAG = 0x40;
const wireSignatureBytes = (version, compact) => compact ? compactSignatureBytes(version) : signatureBytes(version);
const metadataByteLength = (multiple, attested = false) => attested ? 15 + (multiple ? 20 : 0) : 17 + (multiple ? 36 : 0);

function identifierLength(issuerDid, version) {
  if (issuerDid === undefined) return 0;
  if (version === "B" || requiresSeparateKey(signatureAlgorithm(version))) throw new Error("Use the separate public key file");
  if (!isSealIdentifier(issuerDid, version)) {
    throw new Error("Invalid public key identifier");
  }
  return 1 + issuerDid.length;
}

// Shared by the wire encoder and the optional-evidence budget planner.
export function sealEnvelopeOverhead({ attested = false, version = attested ? "4" : "3", multiple = false, pageCount = multiple ? 65535 : 1, identityBytes = 0, issuerDid, compactSignature = true } = {}) {
  return MAGIC_BYTES + metadataByteLength(multiple, version === "4") + wireSignatureBytes(version, compactSignature && canPackSignatureHints(version))
    + (version === "4" ? identityBytes : 0) + identifierLength(issuerDid, version)
    + (version === "B" ? walletHeaderSize(pageCount) : 0) - recoveryBytes(version);
}

export const MAX_ENVELOPE_BYTES = MAX_COMPRESSED_BYTES + 1 + MAX_ISSUER_DID_BYTES + sealEnvelopeOverhead({ version: "6", multiple: true, compactSignature: false });

function pageVersion(bytes, type, firstByte = 81) {
  if (bytes[0] !== firstByte || bytes[1] !== 82 || bytes[2] !== type.charCodeAt(0)) return null;
  const version = String.fromCharCode(bytes[3]);
  return isPageVersion(version) ? version : null;
}

const DOCUMENT_CHUNK_MAGIC = new Uint8Array([81, 82, 68, 53]); // QRD5: compressed document, signed pages inside

function encodedHeader(metadata, encoding) {
  const header = encodeMetadata(metadata);
  if (encoding === "gzip") header[0] |= 1;
  else if (encoding === "zlib") header[0] |= 8;
  else if (encoding !== "plaintext") throw new Error("Unsupported seal encoding");
  return header;
}

// In message recovery formats, M2 binds the exact compression flags and the encoded suffix.
// Earlier local formats bind the complete uncompressed body.
export function sealSignatureMessage(metadata, content, encoding) {
  const version = metadata.version ?? "3";
  if (!isLocalSealVersion(version)) throw new Error("Unsupported local signature version");
  const header = recoveryBytes(version) ? encodedHeader(metadata, encoding) : encodeMetadata(metadata);
  return concatenate([utf8.encode(`QRed signed document v${version}\0`), header, signedContentBytes(content)]);
}

export function encodeMetadata(metadata) {
  const { timestamp, key_id: keyId, pdf = false, page_number: pageNumber, page_count: pageCount } = metadata;
  const attested = metadata.version === "4";
  const milliseconds = Date.parse(timestamp);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || (attested && milliseconds >= 2 ** 48))
    throw new Error("Invalid seal timestamp");
  if (pdf && (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 65535 ||
    !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount)) throw new Error("Invalid PDF page position/count");
  const multiple = pdf && pageCount > 1;
  const fixed = metadataByteLength(multiple, attested);
  const locator = identifierLength(metadata.issuer_did, metadata.version ?? "3");
  const bytes = new Uint8Array(fixed + locator);
  const view = new DataView(bytes.buffer);
  if (metadata.page_evidence && !pdf) throw new Error("Page evidence requires PDF page context");
  bytes[0] = (pdf ? 2 : 0) | (multiple ? 4 : 0) | (metadata.page_evidence ? 16 : 0);
  if (locator) {
    bytes[0] |= KEY_IDENTIFIER_FLAG;
    bytes[fixed] = metadata.issuer_did.length - 1;
    bytes.set(utf8.encode(metadata.issuer_did), fixed + 1);
  }
  if (attested) {
    // Compact account attestations keep millisecond precision for ~8900 years.
    view.setUint32(1, Math.floor(milliseconds / 65536));
    view.setUint16(5, milliseconds % 65536);
    bytes.set(hexToBytes(keyId, 8), 7);
    if (multiple) {
      view.setUint16(15, pageNumber - 1);
      view.setUint16(17, pageCount);
      const root = metadata.document_root;
      if (typeof root !== "string" || !/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/.test(root))
        throw new Error("Invalid 128/256-bit document root");
      bytes.set(hexToBytes(root.slice(0, 32), 16), 19);
    }
  } else {
    // Local records share local metadata, including the full document root.
    view.setBigUint64(1, BigInt(milliseconds));
    bytes.set(hexToBytes(keyId, 8), 9);
    if (multiple) {
      view.setUint16(17, pageNumber - 1);
      view.setUint16(19, pageCount);
      bytes.set(hexToBytes(metadata.document_root, 32), 21);
    }
  }
  return bytes;
}

export function encodeEnvelope(metadata, signature, body, encoding, { compactSignature = true } = {}) {
  const version = metadata.version ?? "3";
  if (metadata.algorithm !== undefined && metadata.algorithm !== signatureAlgorithm(version)) throw new Error("Seal algorithm does not match its version");
  if (signature.length !== signatureBytes(version) || (!body.length && !recoveryBytes(version)) ||
      body.length > MAX_COMPRESSED_BYTES) throw new Error("Invalid seal record length");
  const header = encodedHeader(metadata, encoding);
  const magic = utf8.encode(`QRS${version}`);
  if (version === "4") return concatenate([magic, header, encodeIdentity(metadata.identity), signature, body]);
  if (version === "B") return concatenate([magic, header, encodeWalletHeader(metadata), signature, body]);
  if (compactSignature && canPackSignatureHints(version)) {
    const packed = packSignatureHints(signature, version);
    if (packed) {
      header[0] |= COMPACT_HINTS_FLAG;
      signature = packed;
    }
  }
  return concatenate([magic, header, signature, body]);
}

function hasMagic(bytes, magic) {
  return magic.every((byte, index) => bytes[index] === byte);
}

function isSheetCarrier(bytes) {
  return Boolean(pageVersion(bytes, "C", 113) || pageVersion(bytes, "S", 113));
}

export function decodeEnvelope(bytes) {
  const version = pageVersion(bytes, "S");
  const attested = version === "4";
  if (!version || bytes.length <= MAGIC_BYTES || bytes.length > MAX_ENVELOPE_BYTES) throw new Error("Invalid or truncated seal record");
  const flags = bytes[4];
  const allowed = attested || version === "B" || requiresSeparateKey(signatureAlgorithm(version)) ? 31 : 31 | KEY_IDENTIFIER_FLAG | (hasCompactHints(version) ? COMPACT_HINTS_FLAG : 0);
  if ((flags & ~allowed) || ((flags & 9) === 9) || ((flags & 20) && !(flags & 2))) throw new Error("Unsupported seal flags");
  const multiple = Boolean(flags & 4);
  const compactSignature = Boolean(flags & COMPACT_HINTS_FLAG);
  const signatureLength = wireSignatureBytes(version, compactSignature);
  let signatureOffset = MAGIC_BYTES + metadataByteLength(multiple, attested);
  let identity, issuerDid;
  if (flags & KEY_IDENTIFIER_FLAG) {
    const start = signatureOffset + 1;
    const end = start + bytes[signatureOffset] + 1;
    if (end > bytes.length) throw new Error("Truncated public key identifier");
    issuerDid = strictUtf8.decode(bytes.subarray(start, end));
    if (!isSealIdentifier(issuerDid, version)) throw new Error("Invalid public key identifier");
    signatureOffset = end;
  }
  if (attested) {
    const decoded = decodeIdentity(bytes, signatureOffset);
    identity = decoded.identity;
    signatureOffset = decoded.offset;
  }
  let wallet;
  if (version === "B") {
    if (!(flags & 2) || bytes.length < signatureOffset) throw new Error("Wallet signatures require a PDF page");
    const count = multiple ? bytes[23] * 256 + bytes[24] : 1;
    const end = signatureOffset + walletHeaderSize(count);
    if (end > bytes.length) throw new Error("Truncated wallet header");
    wallet = decodeWalletHeader(bytes.subarray(signatureOffset, end));
    signatureOffset = end;
  }
  const bodyOffset = signatureOffset + signatureLength;
  if (bytes.length < bodyOffset || (bytes.length === bodyOffset && !recoveryBytes(version))) throw new Error("Truncated seal record");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const milliseconds = attested ? view.getUint32(5) * 65536 + view.getUint16(9)
    : Number(view.getBigUint64(5));
  if (!Number.isSafeInteger(milliseconds) || milliseconds > 8640000000000000)
    throw new Error("Invalid seal timestamp");
  const pdf = Boolean(flags & 2);
  const pageNumber = multiple ? view.getUint16(attested ? 19 : 21) + 1 : 1;
  const pageCount = multiple ? view.getUint16(attested ? 21 : 23) : 1;
  if ((multiple && pageCount < 2) || pageNumber > pageCount) throw new Error("Invalid PDF page position/count");
  const encoding = flags & 8 ? "zlib" : flags & 1 ? "gzip" : "plaintext";
  const data = bytes.slice(bodyOffset);
  const bodyLimit = data.length + (data.length ? recoveryBytes(version) : 0);
  if (bodyLimit > (encoding === "plaintext" ? MAX_SEAL_TEXT_BYTES : MAX_COMPRESSED_BYTES)) throw new Error("Seal text exceeds the 8 MiB limit");
  return {
    version, algorithm: signatureAlgorithm(version), timestamp: new Date(milliseconds).toISOString(),
    key_id: bytesToHex(bytes.subarray(attested ? 11 : 13, attested ? 19 : 21)), pdf,
    page_number: pdf ? pageNumber : null, page_count: pdf ? pageCount : null,
    document_root: multiple ? bytesToHex(bytes.subarray(attested ? 23 : 25, attested ? 39 : 57)) : null,
    signature: compactSignature ? unpackSignatureHints(bytes.subarray(signatureOffset, bodyOffset), version)
      : bytes.slice(signatureOffset, bodyOffset), encoding, data,
    ...wallet,
    ...(attested ? { identity } : {}),
    ...(issuerDid ? { issuer_did: issuerDid } : {}),
    ...(flags & 16 ? { page_evidence: true } : {}),
  };
}

export function encodeChunk(digest, index, count, data, version = "3") {
  if (digest.length !== (version === "4" ? 16 : 32) || !Number.isInteger(index) || !Number.isInteger(count) || count < 2 || count > MAX_CHUNKS || index < 0 || index >= count || !data.length) throw new Error("Invalid chunk index/count");
  const header = new Uint8Array(chunkHeaderBytes(version));
  if (!isPageVersion(version)) throw new Error("Unsupported chunk version");
  header.set(utf8.encode(`QRC${version}`));
  header.set(digest, 4);
  const view = new DataView(header.buffer);
  view.setUint16(version === "4" ? 20 : 36, index);
  view.setUint16(version === "4" ? 22 : 38, count);
  return concatenate([header, data]);
}

export function pageDocumentId(page) {
  return page.algorithm === ED25519 ? `S-${encodeBase64Url(page.signature)}` : `H-${bytesToHex(sha256Sync(pageRecordBytes(page)))}`;
}

export function decodeTransport(bytes) {
  if (bytes.length > MAX_QR_PAYLOAD_BYTES) throw new Error("Seal exceeds QR capacity");
  if (isSheetCarrier(bytes)) { // Lowercase q indicates a seal sheet.
    const original = bytes.slice();
    original[0] = 81;
    return { ...decodeTransport(original), seal_sheet: true };
  }
  if (pageVersion(bytes, "S")) {
    const envelope = decodeEnvelope(bytes);
    return { ...envelope, format_id: `QRED${envelope.version}`, document_id: pageDocumentId(envelope),
      chunk_number: 0, total_chunks: 1, multipart: false, bytes };
  }
  if (hasMagic(bytes, DOCUMENT_CHUNK_MAGIC)) {
    if (bytes.length <= CHUNK_HEADER_BYTES) throw new Error("Truncated document seal");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const index = view.getUint16(36), count = view.getUint16(38);
    if (count < 1 || count > MAX_CHUNKS || index >= count) throw new Error("Invalid document seal index/count");
    const digest = bytes.slice(4, 36);
    return { format_id: "QRED5", version: "5", document_id: `D-${bytesToHex(digest)}`,
      document_bundle: true, seal_sheet: true, multipart: true, chunk_number: index, total_chunks: count,
      digest, data: bytes.slice(CHUNK_HEADER_BYTES), bytes };
  }
  const version = pageVersion(bytes, "C");
  const attested = version === "4";
  if (!version || bytes.length <= chunkHeaderBytes(version))
    throw new Error("Unknown or truncated seal format");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const index = view.getUint16(attested ? 20 : 36), count = view.getUint16(attested ? 22 : 38);
  if (count < 2 || count > MAX_CHUNKS || index >= count) throw new Error("Invalid chunk index/count");
  const digest = bytes.slice(4, attested ? 20 : 36);
  return { format_id: `QRED${version}`, version, document_id: `C-${bytesToHex(digest)}`,
    chunk_number: index, total_chunks: count, multipart: true, digest, data: bytes.slice(chunkHeaderBytes(version)), bytes };
}

export function sealString(bytes, bootstrapUrl = DEFAULT_BOOTSTRAP_URL) {
  const version = String.fromCharCode(bytes[3]);
  return `${(bootstrapUrl || DEFAULT_BOOTSTRAP_URL).split("#")[0]}#QRED${version}:${encodeBase64Url(bytes)}`;
}

// A placement hint of equal length keeps even a full V40 symbol printable.
// Only canonical QRS/QRC bytes participate in identity, digest and signature checks.
export function sealSheetString(seal) {
  const bytes = qrPayloadBytes(seal);
  if (decodeTransport(bytes).document_bundle) return seal;
  bytes[0] = 113;
  return sealString(bytes);
}

export function isSealFragment(fragment) {
  return /^QRED[3456789AB]:/.test(fragment);
}

export function qrPayloadBytes(value) {
  const fragment = value.includes("#") ? value.slice(value.indexOf("#") + 1) : value;
  if (!isSealFragment(fragment)) return utf8.encode(value);
  const encoded = fragment.slice(6);
  if (!encoded || encoded.length > Math.ceil(MAX_QR_PAYLOAD_BYTES / 3) * 4 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error("Invalid compact seal encoding");
  const bytes = decodeBase64Url(encoded);
  if (encodeBase64Url(bytes) !== encoded) throw new Error("Invalid compact seal encoding");
  if (bytes[3] !== fragment.charCodeAt(4)) throw new Error("Seal version does not match its framing");
  return bytes;
}

export function qrPayloadText(bytes) {
  if (isSheetCarrier(bytes) ||
      hasMagic(bytes, DOCUMENT_CHUNK_MAGIC) || pageVersion(bytes, "S") || pageVersion(bytes, "C")) {
    decodeTransport(bytes);
    return sealString(bytes);
  }
  return strictUtf8.decode(bytes);
}

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 as keccak } from "@noble/hashes/sha3.js";
import { bytesEqual, bytesToHex, concatenate, hexToBytes, utf8 } from "./byteCodec.js";
import { addressBytes } from "./walletRecord.js";

const domainFields = [["name", "string"], ["version", "string"], ["chainId", "uint256"]];
const common = [["purpose", "string"], ["signer", "address"], ["sealedAt", "string"],
  ["originalPages", "uint256"], ["documentRoot", "bytes32"]];
const final = [["finalPages", "uint256"], ["pdfBytes", "uint256"], ["pdfSha256", "bytes32"], ["pageRecords", "bytes32"]];
const fields = pairs => pairs.map(([name, type]) => ({ name, type }));

// Only these two fixed schemas are constructed. No caller-supplied wallet messages.
export function walletTypedData({ wallet_address, chain_id, timestamp, page_count, document_root }, receipt) {
  const primaryType = receipt ? "QRedFinalPDF" : "QRedDocument";
  return {
    types: { EIP712Domain: fields(domainFields), [primaryType]: fields(receipt ? [...common, ...final] : common) },
    primaryType,
    domain: { name: "QRed Document Seal", version: "1", chainId: chain_id },
    message: {
      purpose: receipt ? "Sign the finished QRed PDF" : "Seal QRed document pages",
      signer: wallet_address, sealedAt: timestamp, originalPages: page_count, documentRoot: "0x" + document_root,
      ...(receipt && {
        finalPages: receipt.finalPages, pdfBytes: receipt.pdfLength,
        pdfSha256: "0x" + bytesToHex(receipt.digest), pageRecords: "0x" + bytesToHex(receipt.recordRoot),
      }),
    },
  };
}

function word(type, value) {
  if (type === "string") return keccak(utf8.encode(value));
  if (type === "bytes32" && value.startsWith("0x")) return hexToBytes(value.slice(2), 32);
  const bytes = new Uint8Array(32);
  if (type === "address") bytes.set(addressBytes(value), 12);
  else if (type === "uint256" && Number.isSafeInteger(value) && value > 0) new DataView(bytes.buffer).setBigUint64(24, BigInt(value));
  else throw new Error("Invalid wallet field");
  return bytes;
}

function hashStruct(name, schema, values) {
  const declaration = name + "(" + schema.map(field => field.type + " " + field.name).join(",") + ")";
  return keccak(concatenate([keccak(utf8.encode(declaration)), ...schema.map(field => word(field.type, values[field.name]))]));
}

export function walletDigest({ types, domain, primaryType, message }) {
  return keccak(concatenate([Uint8Array.of(0x19, 1), hashStruct("EIP712Domain", types.EIP712Domain, domain),
    hashStruct(primaryType, types[primaryType], message)]));
}

export function parseWalletSignature(value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(value)) throw new Error("Expected a 65-byte Ethereum signature.");
  const bytes = hexToBytes(value.slice(2).toLowerCase(), 65);
  if (bytes[64] === 27 || bytes[64] === 28) bytes[64] -= 27;
  return bytes;
}

export function verifyWalletSignature(signature, page, receipt) {
  try {
    if (signature.length !== 65 || signature[64] > 1) return false;
    const digest = walletDigest(walletTypedData(page, receipt));
    const sig = secp256k1.Signature.fromBytes(signature.subarray(0, 64), "compact").addRecoveryBit(signature[64]);
    if (sig.hasHighS()) return false;
    const point = sig.recoverPublicKey(digest).toBytes(false);
    const recovered = keccak(point.subarray(1)).subarray(12);
    return bytesEqual(recovered, addressBytes(page.wallet_address)) &&
      secp256k1.verify(sig.toBytes("compact"), digest, point, { prehash: false });
  } catch { return false; }
}

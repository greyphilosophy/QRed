import { bytesToHex, concatenate, hexToBytes, sha256, utf8 } from "./byteCodec.js";

export function walletHeaderSize(pageCount) {
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 65535) throw new Error("Invalid wallet page count");
  return 28 + Math.ceil(Math.log2(pageCount)) * 32;
}

export function addressBytes(address) {
  if (typeof address !== "string" || !/^0x[0-9a-f]{40}$/.test(address) || /^0x0+$/.test(address)) {
    throw new Error("Invalid Ethereum address");
  }
  return hexToBytes(address.slice(2), 20);
}

export async function walletKeyId(address, digest = sha256) {
  return bytesToHex((await digest(addressBytes(address))).subarray(0, 8));
}

function checkChain(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Unsupported Ethereum network ID");
  return id;
}

export function encodeWalletHeader({ pdf, page_count: count, wallet_address: address, chain_id: chainId, wallet_proof: proof }) {
  const header = new Uint8Array(walletHeaderSize(count));
  if (!pdf || !Array.isArray(proof) || proof.length * 32 !== header.length - 28) throw new Error("Invalid wallet page proof");
  header.set(addressBytes(address));
  new DataView(header.buffer).setBigUint64(20, BigInt(checkChain(chainId)));
  proof.forEach((value, i) => header.set(hexToBytes(value, 32), 28 + 32 * i));
  return header;
}

export function decodeWalletHeader(header) {
  const wallet_address = "0x" + bytesToHex(header.subarray(0, 20));
  addressBytes(wallet_address);
  const chain_id = checkChain(Number(new DataView(header.buffer, header.byteOffset, header.byteLength).getBigUint64(20)));
  const wallet_proof = [];
  for (let i = 28; i < header.length; i += 32) wallet_proof.push(bytesToHex(header.subarray(i, i + 32)));
  return { wallet_address, chain_id, wallet_proof };
}

function position(number) {
  return Uint8Array.of(number >>> 8, number);
}

export async function walletLeaf(body, number, evidence, digest = sha256) {
  const bytes = concatenate([utf8.encode("QRed wallet page vB\0"), position(number), Uint8Array.of(evidence ? 1 : 0), body]);
  return bytesToHex(await digest(bytes));
}

// All pages share a root signature. Include the authenticated position in record IDs.
export function pageRecordBytes({ version, signature, page_number: number }) {
  return version === "B" ? concatenate([signature, position(number)]) : signature;
}

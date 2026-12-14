import {
  bytesEqual, bytesToHex, concatenate, decodeEnvelope, decodeTransport, hexToBytes,
  MAX_CHUNKS, MAX_ENVELOPE_BYTES, qrPayloadBytes, sealSignatureMessage, strictUtf8, utf8,
} from "../../../src/sealFormat.js";
import { decodeFixedBase64 } from "../../../src/attestation.js";
import { decodeDocumentBundle } from "../../../src/documentBundle.js";
import { documentMerkleRoot } from "../../../src/documentRoot.js";
import { decompressBytes } from "../../../src/sealCompression.js";
import { decodePageEvidence } from "../../../src/pageEvidence.js";
import { receiptBytes, terminalProfile } from "../../../src/pdf/receiptBytes.js";
import { finalPdfReceiptMessage } from "../../../src/finalPdfReceiptFormat.js";
import { sha256, verifyAsync } from "../provider.js";
import { serviceError } from "../services.js";

export class InputError extends Error {}
function requireInput(condition, reason) {
  if (!condition) throw new InputError(reason);
}

export async function startup() {
  const key = hexToBytes("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", 32);
  const sig = hexToBytes("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
    "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b", 64);
  const hash = await sha256(utf8.encode("abc"));
  if (bytesToHex(hash) !== "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" ||
      !await verifyAsync(sig, new Uint8Array(), key) || await verifyAsync(sig, Uint8Array.of(1), key)) throw serviceError();
}

function publicBytes(value, length) {
  const encoded = value.trim().replaceAll("+", "-").replaceAll("/", "_");
  try {
    const unpadded = encoded.replace(/=+$/, "");
    if (encoded.includes("=") && encoded !== unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, "=")) throw new Error();
    return decodeFixedBase64(unpadded, length);
  } catch {
    throw new InputError(length === 32 ? "Choose a 32-byte Ed25519 public key in Base64 or Base64URL." :
      "Enter a 64-byte Ed25519 signature in Base64 or Base64URL.");
  }
}

function frame(value) {
  const fragment = value.slice(value.indexOf("#") + 1);
  requireInput(value.length <= 8192 && /^QRED[35]:/.test(fragment), "Use QRed v3 seals or a v5 bundle of v3 pages.");
  return decodeTransport(qrPayloadBytes(fragment));
}

async function records(input) {
  const lines = input.trim().split(/\r?\n/u, MAX_CHUNKS + 1);
  requireInput(lines.length <= MAX_CHUNKS, "Too many seal fragments.");
  const first = frame(lines[0]);
  requireInput(first.total_chunks === lines.length, "Supply every fragment of one record or bundle exactly once.");
  if (!first.multipart) return [first];
  const parts = new Array(lines.length);
  let size = 0;
  for (const line of lines) {
    const part = frame(line);
    requireInput(part.multipart && part.version === first.version && part.total_chunks === lines.length &&
      !parts[part.chunk_number] && bytesEqual(part.digest, first.digest), "Mixed or duplicate fragments.");
    size += part.data.length;
    requireInput(size <= MAX_ENVELOPE_BYTES, "The record exceeds the size limit.");
    parts[part.chunk_number] = part.data;
  }
  const packet = concatenate(parts);
  requireInput(bytesEqual(await sha256(packet), first.digest), "The fragment digest does not match.");
  if (!first.document_bundle) return [decodeEnvelope(packet)];
  return decodeDocumentBundle(packet, 64);
}

function checkKey(id, actual) {
  requireInput(id === actual, "The public key does not match the key reference. Check its source.");
}

async function checkSignature(signature, message, key) {
  requireInput(await verifyAsync(signature, message, key), "Signature verification failed. Check the public key and the original input.");
}

async function verifyRecords(input, key, id) {
  const pages = await records(input), bodies = [];
  for (const page of pages) {
    requireInput(page.version === "3", "Only Ed25519 v3 page records are supported.");
    checkKey(id, page.key_id);
    const body = page.encoding === "plaintext" ? page.data : await decompressBytes([page.data], page.encoding);
    await checkSignature(page.signature, sealSignatureMessage(page, body), key);
    if (page.page_evidence) decodePageEvidence(body);
    else strictUtf8.decode(body);
    bodies.push(body);
  }
  if (pages.length > 1) {
    requireInput(await documentMerkleRoot(bodies) === pages[0].document_root, "The ordered page hashes do not match the signed root.");
    return { state: "verified", title: "Bundle signatures verified", detail: pages.length + " signed records and their ordered root match." };
  }
  const page = pages[0];
  if (page.page_count > 1) return { state: "partial", title: "One page signature verified",
    detail: "Page " + page.page_number + " of " + page.page_count + ". The other pages and document root remain unchecked." };
  return { state: "verified", title: "Seal signature verified", detail: "One signed record matches the supplied public key." };
}

async function verifyReceipt(bytes, key, id) {
  const terminal = terminalProfile(bytes);
  requireInput(terminal.supported && terminal.candidates.length, "Choose an original QRed PDF with a final receipt.");
  const { fields, base } = receiptBytes(bytes, terminal);
  requireInput(fields.mode === 3, "Only local Ed25519 v3 receipts are supported.");
  checkKey(id, fields.keyId);
  await checkSignature(fields.signature, finalPdfReceiptMessage(fields.header, await sha256(base)), key);
  return { state: "verified", title: "PDF receipt signature verified",
    detail: "The signed receipt covers the reconstructed PDF bytes. Page count, individual seals and their order remain unchecked." };
}

const MiB = 1024 * 1024;
export async function evaluate({ mode, file, keyFile, signature, expected, verifyPdf, progress }) {
  requireInput(file, "Choose a file first.");
  const max = { digest: 32, pdf: 32, receipt: 32, records: 18, detached: 8 }[mode];
  requireInput(file.size <= max * MiB, "Choose a file no larger than " + max + " MiB.");
  if (mode === "digest") {
    const known = expected.trim().toLowerCase();
    requireInput(!known || /^[0-9a-f]{64}$/.test(known), "Enter exactly 64 hexadecimal digits or leave the field blank.");
    const hash = bytesToHex(await sha256(await file.arrayBuffer()));
    const mismatch = known && known !== hash;
    return { state: mismatch ? "failed" : known ? "matched" : "computed", hash,
      title: mismatch ? "SHA-256 mismatch" : known ? "SHA-256 matches" : "SHA-256 calculated",
      detail: "This digest covers every byte in the selected file. It does not authenticate a signer." };
  }
  requireInput(keyFile && keyFile.size <= 4096 && !/private|secret|seed/i.test(keyFile.name),
    "Choose only the issuer’s public key text file (up to 4 KiB).");
  const key = publicBytes(await keyFile.text(), 32);
  const fingerprint = bytesToHex(await sha256(key)), id = fingerprint.slice(0, 16);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let result;
  if (mode === "pdf" && verifyPdf) {
    const match = await verifyPdf(bytes, key, progress);
    requireInput(match, "No complete v3 PDF match. Check the key, receipt and readable page seals.");
    result = { state: "verified", title: "PDF and page signatures verified",
      detail: "Authenticated " + match.records + " signed page record(s) and a receipt covering " +
        match.pages + " PDF page(s). Issuer authority and visible text remain separate checks." };
  } else if (mode === "records") result = await verifyRecords(strictUtf8.decode(bytes), key, id);
  else if (mode === "receipt") result = await verifyReceipt(bytes, key, id);
  else {
    requireInput(mode === "detached", "Unsupported operation.");
    await checkSignature(publicBytes(signature, 64), bytes, key);
    result = { state: "verified", title: "File signature verified", detail: "The supplied Ed25519 signature covers all bytes of this file." };
  }
  return { ...result, fingerprint };
}

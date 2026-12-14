import { decodeFixedBase64 } from "../attestation.js";
import { bytesEqual, concatenate, encodeBase64Url, utf8 } from "../byteCodec.js";
import { decodeFinalPdfReceipt, finalPdfReceiptProfile, finalPdfReceiptProfileForLine } from "../finalPdfReceiptFormat.js";

const TAIL_BYTES = 2048;
const ascii = bytes => String.fromCharCode(...bytes);

export function byteInput(input) {
  if (!ArrayBuffer.isView(input) || input.BYTES_PER_ELEMENT !== 1) throw new TypeError("PDF inspection requires a byte array");
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

function terminalComments(bytes, trailerIndex) {
  const candidates = [];
  let lowerBound = Math.max(0, trailerIndex - TAIL_BYTES), cursor = trailerIndex - 1;
  while (cursor > lowerBound) {
    let start = cursor - 1;
    while (start >= lowerBound && bytes[start] !== 10) start--;
    if (start < lowerBound) return { candidates, limited: true };
    start++;
    const line = ascii(bytes.subarray(start, cursor));
    if (line.trim() && !/^[\t \f\0]*%/u.test(line)) break;
    if (line.trimStart().startsWith("%QRED-FINAL-PDF")) {
      const profile = finalPdfReceiptProfileForLine(line);
      if (!candidates.length && profile?.lines > 1) {
        lowerBound = Math.max(0, trailerIndex - TAIL_BYTES - profile.addedBytes);
      }
      candidates.push({ line, start, profile });
    }
    cursor = start - 1;
  }
  return { candidates, limited: false };
}

export function terminalProfile(bytes) {
  const start = Math.max(0, bytes.length - TAIL_BYTES), tail = ascii(bytes.subarray(start));
  const lastTrailer = tail.lastIndexOf("\nstartxref\n");
  const comments = lastTrailer >= 0 ? terminalComments(bytes, start + lastTrailer + 1) : { candidates: [], limited: false };
  const match = /\nstartxref\n([1-9][0-9]{0,15})\n%%EOF$/u.exec(tail);
  const supported = match && match.index + match[0].length === tail.length;
  if (!supported) return { ...comments, supported: false };
  const index = start + match.index + 1, offset = Number(match[1]);
  const header = /^%PDF-(?:1\.[0-7]|2\.0)\n/u.test(ascii(bytes.subarray(0, 16)));
  return { ...comments, index, offset,
    supported: header && Number.isSafeInteger(offset) && offset > 0 && offset < index };
}

function receiptBlock(receipt) {
  const { lineChars, prefix } = finalPdfReceiptProfile(receipt[0]);
  const encoded = encodeBase64Url(receipt);
  let block = "";
  for (let i = 0; i < encoded.length; i += lineChars) block += prefix + encoded.slice(i, i + lineChars) + "\n";
  return utf8.encode(block);
}

function readReceiptBlock({ candidates, index }) {
  const { profile } = candidates[0];
  const start = candidates.at(-1).start;
  if (!profile || candidates.length !== profile.lines || start + profile.addedBytes !== index ||
      candidates.some(item => item.profile !== profile)) {
    throw new Error("The final PDF receipt is malformed, displaced or duplicated");
  }
  const encoded = candidates.map(item => item.line.slice(profile.prefix.length)).reverse().join("");
  return { receipt: decodeFixedBase64(encoded, profile.bytes), start };
}

export function embed(base, receipt) {
  const terminal = terminalProfile(base);
  if (!terminal.supported || terminal.candidates.length || terminal.limited) throw new Error("The finished PDF cannot carry an exact-file receipt");
  return concatenate([base.subarray(0, terminal.index), receiptBlock(receipt), base.subarray(terminal.index)]);
}

export function receiptBytes(original, terminal) {
  if (!terminal.supported || terminal.limited || !terminal.candidates.length) throw new Error("Missing or unsupported receipt");
  const { receipt, start } = readReceiptBlock(terminal);
  const fields = decodeFinalPdfReceipt(receipt);
  const base = concatenate([original.subarray(0, start), original.subarray(terminal.index)]);
  if (terminal.offset >= start || fields.pdfLength !== base.length || !bytesEqual(embed(base, receipt), original)) throw new Error("The PDF length or receipt placement changed");
  return { base, fields, receipt };
}

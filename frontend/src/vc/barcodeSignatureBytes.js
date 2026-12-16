import { requireLicense as check } from "./aamva.js";

// Adobe Ascii85, without framing, whitespace or zero compression.
export function ascii85(value) {
  check(value.length <= 90 && /^[!-u]+$/.test(value) && value.length % 5 !== 1);
  const bytes = new Uint8Array(Math.floor(value.length * 4 / 5));
  for (let i = 0, offset = 0; i < value.length; i += 5) {
    const group = value.slice(i, i + 5);
    let n = 0;
    for (const digit of group.padEnd(5, "u")) n = n * 85 + digit.charCodeAt(0) - 33;
    check(n <= 0xffffffff);
    const pad = 5 - group.length;
    if (pad) {
      const canonical = Math.floor(n / 256 ** pad) * 256 ** pad;
      check(Math.floor(canonical / 85 ** pad) === Math.floor(n / 85 ** pad));
    }
    for (let j = 3; j >= pad; j--) bytes[offset++] = n >>> (8 * j);
  }
  return bytes;
}

// The older jurisdiction-specific elements contain two positive DER INTEGERs.
export function derSignature(bytes) {
  check(bytes[0] === 0x30 && bytes[1] === bytes.length - 2 && bytes.length <= 72);
  const raw = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    check(bytes[at++] === 2);
    const length = bytes[at++];
    check(length > 0 && length <= 33 && at + length <= bytes.length && bytes[at] < 128);
    const next = at + length;
    if (bytes[at] === 0) {
      check(length > 1 && bytes[at + 1] >= 128);
      at++;
    }
    check(next - at <= 32);
    raw.set(bytes.subarray(at, next), end - (next - at));
    at = next;
  }
  check(at === bytes.length);
  return raw;
}

const order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export function signatureBytes(value, standard) {
  const bytes = standard ? ascii85(value) : derSignature(ascii85(value.trimEnd()));
  check(bytes.length === 64);
  for (const start of [0, 32]) {
    let scalar = 0n;
    for (const digit of bytes.subarray(start, start + 32)) scalar = scalar * 256n + BigInt(digit);
    check(scalar > 0n && scalar < order);
  }
  return bytes;
}

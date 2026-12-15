import { bytesEqual } from "./byteCodec.js";

// FIPS 204 HintBitPack uses sorted coefficient indices and cumulative counts.
// Rank the same subsets by weight, then by colexicographic rank. The transport
// retains the entire challenge and response and reconstructs the standard hints.
function choose(n, k) {
  if (k < 0 || n < k) return 0n;
  k = Math.min(k, n - k);
  let result = 1n;
  for (let j = 1; j <= k; j++) result = (result * BigInt(n - j + 1)) / BigInt(j);
  return result;
}
function makeProfile(polynomials, weight, prefix, packedBytes) {
  const n = polynomials * 256;
  const offsets = [0n];
  for (let w = 0; w <= weight; w++) offsets.push(offsets[w] + choose(n, w));
  // Planning precedes signing. Every possible hint set must fit the smaller field.
  const capacity = 1n << BigInt(8 * packedBytes);
  const canPack = packedBytes < weight + polynomials && offsets[weight + 1] <= capacity;
  return { polynomials, weight, prefix, packedBytes, n, offsets, canPack };
}
const profiles = new Map([
  ["6", makeProfile(6, 55, 3248, 43)],
  ["7", makeProfile(4, 80, 2336, 51)],
]);
export function hasCompactHints(version) {
  return profiles.has(version);
}
export function canPackSignatureHints(version) {
  return profiles.get(version)?.canPack ?? false;
}
export function compactSignatureBytes(version) {
  const p = profiles.get(version);
  if (!p) throw new Error("Unsupported compact signature version");
  return p.prefix + p.packedBytes;
}
function hintPositions(signature, p) {
  const { prefix, weight, polynomials } = p;
  if (signature.length !== prefix + weight + polynomials) throw new Error("Invalid signature length");
  const hints = signature.subarray(prefix);
  const positions = [];
  let start = 0;
  for (let poly = 0; poly < polynomials; poly++) {
    const end = hints[weight + poly];
    if (end < start || end > weight) throw new Error("Invalid signature hint counts");
    let previous = -1;
    for (let j = start; j < end; j++) {
      if (hints[j] <= previous) throw new Error("Invalid signature hint order");
      previous = hints[j];
      positions.push(poly * 256 + previous);
    }
    start = end;
  }
  if (hints.subarray(start, weight).some((byte) => byte !== 0)) throw new Error("Invalid signature hint padding");
  return positions;
}
export function packSignatureHints(signature, version) {
  const p = profiles.get(version);
  if (!p) throw new Error("Unsupported compact signature version");
  const positions = hintPositions(signature, p);
  let rank = p.offsets[positions.length];
  for (let j = 0; j < positions.length; j++) rank += choose(positions[j], j + 1);
  const result = new Uint8Array(compactSignatureBytes(version));
  result.set(signature.subarray(0, p.prefix));
  for (let j = result.length - 1; j >= p.prefix; j--) {
    result[j] = Number(rank & 255n);
    rank >>= 8n;
  }
  if (rank !== 0n || result.length >= signature.length) return null;
  return bytesEqual(unpackSignatureHints(result, version), signature) ? result : null;
}
export function unpackSignatureHints(signature, version) {
  const p = profiles.get(version);
  if (!p || signature.length !== compactSignatureBytes(version)) throw new Error("Invalid compact signature length");
  const { prefix, weight, polynomials, n, offsets } = p;
  let rank = 0n;
  for (const byte of signature.subarray(prefix)) rank = (rank << 8n) | BigInt(byte);
  if (rank >= offsets[weight + 1]) throw new Error("Invalid compact signature hint rank");
  let w = 0;
  while (rank >= offsets[w + 1]) w++;
  rank -= offsets[w];
  const positions = new Array(w);
  // Descend in colex order. Adjacent binomial coefficients can be
  // calculated exactly from one another, with at most n iterations.
  let pos = n - 1,
    count = choose(pos, w);
  while (w > 0) {
    if (count <= rank) {
      positions[w - 1] = pos;
      rank -= count;
      if (w === 1) break;
      count = (count * BigInt(w)) / BigInt(pos);
      w--;
    } else {
      count = (count * BigInt(pos - w)) / BigInt(pos);
    }
    pos--;
  }
  const result = new Uint8Array(prefix + weight + polynomials);
  result.set(signature.subarray(0, prefix));
  let j = 0;
  for (let poly = 0; poly < polynomials; poly++) {
    while (j < positions.length && positions[j] < (poly + 1) * 256) {
      result[prefix + j] = positions[j] % 256;
      j++;
    }
    result[prefix + weight + poly] = j;
  }
  return result;
}

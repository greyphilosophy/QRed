// Independent decoder for ePrint 2026/420, Algorithms 4 and 8.
// Use Node SHAKE, bit strings and schoolbook negacyclic multiplication.
// This oracle shares no Falcon, packing or QRed code with the application.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";

const bits = (n, width) => n.toString(2).padStart(width, "0");
const binary = bytes => Array.from(bytes, x => bits(x, 8)).join("");
const toBytes = str => Buffer.from(str.match(/.{1,8}/g)?.map(b => parseInt(b.padEnd(8, "0"), 2)) || []);

function decompress(bytes, n) {
  const input = binary(bytes);
  let i = 0;
  const coefficients = Array.from({ length: n }, () => {
    const sign = input[i++];
    const low = parseInt(input.slice(i, i + 7), 2);
    i += 7;
    const end = input.indexOf("1", i);
    assert.ok(end >= i && end - i < 16);
    const value = low + (end - i) * 128;
    i = end + 1;
    assert.ok(sign === "0" || value > 0);
    return sign === "1" ? -value : value;
  });
  assert.ok(!input.slice(i).includes("1"));
  return coefficients;
}

function hash(tag, vector, extra, count) {
  const stream = createHash("shake256", { outputLength: 4096 })
    .update("ForgedPQ FALCON-MRM " + tag)
    .update(toBytes(vector.map(x => bits(x, 14)).join("")))
    .update(extra).digest();
  const result = [];
  for (let i = 0; result.length < count; i += 2) {
    const word = stream.readUInt16BE(i);
    if (word < 61445) result.push(word % 12289);
  }
  return result;
}

export function referenceRecovery(pk, signature, m2) {
  const small = pk[0] === 9;
  const [n, width, lambda, gamma, norm] = small ? [512, 625, 19, 15, 34034726] : [1024, 1239, 38, 24, 70265242];
  assert.equal(pk.length, small ? 897 : 1793);
  assert.equal(pk[0], small ? 9 : 10);
  assert.equal(signature.length, small ? 1251 : 2479);
  assert.equal(signature[0], small ? 121 : 122);
  const h = binary(pk.subarray(1)).match(/.{14}/g).map(b => parseInt(b, 2));
  assert.ok(h.every(x => x < 12289));
  const s1 = decompress(signature.subarray(1, 1 + width), n);
  const s2 = decompress(signature.subarray(1 + width), n);
  assert.ok([...s1, ...s2].reduce((total, x) => total + x * x, 0) <= norm);
  const c = s1.map((x, i) => {
    for (let j = 0; j < n; j++) x += s2[j] * (i >= j ? h[i-j] : -h[i-j+n]);
    return ((x % 12289) + 12289) % 12289;
  });
  const c1 = c.slice(0, lambda);
  const salted = hash("H2", c1, new Uint8Array(), n - lambda).map((x, i) => (c[i+lambda] + 12289 - x) % 12289);
  assert.deepEqual(hash("H1", salted, m2, lambda), c1);
  let encoded = "";
  const digits = salted.slice(gamma);
  const groups = small ? [...Array(39).fill(12), ...Array(5).fill(2)] : [...Array(80).fill(12), 2];
  for (const length of groups) {
    const block = digits.splice(0, length);
    assert.equal(block.length, length);
    const value = block.reduceRight((n, x) => n * 12289n + BigInt(x), 0n);
    const size = block.length === 12 ? 163 : 27;
    assert.ok(value < (1n << BigInt(size)));
    encoded += bits(value, size);
  }
  assert.equal(digits.length, 0);
  assert.equal(encoded.length, small ? 6492 : 13067);
  const delimiter = encoded.lastIndexOf("1");
  assert.ok(delimiter >= 0 && delimiter % 8 === 0);
  return toBytes(encoded.slice(0, delimiter));
}

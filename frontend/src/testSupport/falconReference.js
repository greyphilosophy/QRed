// Independent decoder for ePrint 2026/420, Algorithms 4 and 8.
// Use Node SHAKE, bit strings and schoolbook negacyclic multiplication.
// This oracle shares no Falcon, packing or QRed code with the application.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";

const bits = (n, width) => n.toString(2).padStart(width, "0");
const binary = bytes => Array.from(bytes, x => bits(x, 8)).join("");
const toBytes = str => Buffer.from(str.match(/.{1,8}/g)?.map(b => parseInt(b.padEnd(8, "0"), 2)) || []);

function decompress(bytes) {
  const input = binary(bytes);
  let i = 0;
  const coefficients = Array.from({ length: 1024 }, () => {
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
  assert.equal(pk.length, 1793);
  assert.equal(pk[0], 10);
  assert.equal(signature.length, 2479);
  assert.equal(signature[0], 122);
  const h = binary(pk.subarray(1)).match(/.{14}/g).map(b => parseInt(b, 2));
  assert.ok(h.every(x => x < 12289));
  const s1 = decompress(signature.subarray(1, 1240));
  const s2 = decompress(signature.subarray(1240));
  assert.ok([...s1, ...s2].reduce((total, x) => total + x * x, 0) <= 70265242);
  const c = s1.map((x, i) => {
    for (let j = 0; j < 1024; j++) x += s2[j] * (i >= j ? h[i-j] : -h[i-j+1024]);
    return ((x % 12289) + 12289) % 12289;
  });
  const c1 = c.slice(0, 38);
  const salted = hash("H2", c1, new Uint8Array(), 986).map((x, i) => (c[i+38] + 12289 - x) % 12289);
  assert.deepEqual(hash("H1", salted, m2, 38), c1);
  let encoded = "";
  for (let i = 24; i < salted.length; i += 12) {
    const block = salted.slice(i, i + 12);
    const value = block.reduceRight((n, x) => n * 12289n + BigInt(x), 0n);
    const size = block.length === 12 ? 163 : 27;
    assert.ok(value < (1n << BigInt(size)));
    encoded += bits(value, size);
  }
  const delimiter = encoded.lastIndexOf("1");
  assert.ok(delimiter >= 0 && delimiter % 8 === 0);
  return toBytes(encoded.slice(0, delimiter));
}

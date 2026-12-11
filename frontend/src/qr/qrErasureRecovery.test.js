import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { createQRedQrSymbol, createQRedQrData } from "../qredQr.js";
import { encodeChunk, sealString } from "../sealFormat.js";
import { bytePayloadFromCodewords, qredPayloadFromScanResult } from "./qrPayload.js";
import { readErasedQrMatrix, recoverBitErasedDataCodewords, recoverErasedDataCodewords } from "./qrErasureRecovery.js";
import { codewordsFromMatrix, EC_BLOCKS_BY_LEVEL, EC_CODEWORDS_BY_LEVEL } from "./qrLowLevel.js";

function fixture() {
  const payload = new Uint8Array(720);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 17 + (i >>> 2) * 37) & 255;
  // Use a correctly framed QRC3 transport chunk. Arbitrary bytes are not
  // a QRed seal and must be rejected by seal recovery.
  const seal = sealString(encodeChunk(new Uint8Array(32).fill(23), 0, 4, payload));
  const symbol = createQRedQrSymbol(seal, { errorCorrectionLevel: "L" });
  const size = symbol.modules.size;
  const bits = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    bits[row * size + col] = Number(Boolean(symbol.modules.get(row, col)));
  }
  return { seal, symbol, size, bits, unknown: new Uint8Array(bits.length) };
}

function recoveredSeal(qr, bits, unknown) {
  const result = readErasedQrMatrix(bits, unknown, qr.symbol.version);
  return qredPayloadFromScanResult(result && {
    data: "", binaryData: bytePayloadFromCodewords(result.dataCodewords, qr.symbol.version), version: qr.symbol.version,
  });
}

function firstBlockModules(qr) {
  const version = qr.symbol.version;
  const blockCount = EC_BLOCKS_BY_LEVEL[1][version], firstBlock = [];
  let index = 0, upward = true;
  // Select bits of the first interleaved data block via the public QR
  // traversal, keeping the version and format fields intact.
  for (let right = qr.size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let k = 0; k < qr.size; k++) for (const x of [right, right - 1]) {
      const y = upward ? qr.size - 1 - k : k;
      if (qr.symbol.modules.isReserved(y, x)) continue;
      if (Math.floor(index / 8) % blockCount === 0) firstBlock.push(y * qr.size + x);
      index++;
    }
    upward = !upward;
  }
  return { firstBlock, blockCount };
}

describe("QR Reed-Solomon erasure-aware recovery", () => {
  it("reads the original complete byte payload without changing its signed wire format", () => {
    const qr = fixture();
    const data = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" });
    const matrix = Array.from({ length: qr.size }, (_, row) =>
      Array.from({ length: qr.size }, (_, col) => Boolean(qr.bits[row * qr.size + col])));
    const extracted = codewordsFromMatrix(matrix, qr.symbol.version);
    const difference = extracted.codewords.reduce((sum, byte, i) => sum + Number(byte !== data.codewords[i]), 0);
    const corrected = recoverErasedDataCodewords(data.codewords, data.version, 1);
    expect(difference).toBe(0);
    expect(extracted.ecLevelBits).toBe(1);
    expect(Array.from(corrected ?? [])).toEqual(Array.from(data.bytes));
    expect(recoveredSeal(qr, qr.bits, qr.unknown)).toBe(qr.seal);
  });

  it("reconstructs codeword erasures when opaque text covers known module positions", () => {
    const qr = fixture();
    const bits = qr.bits.slice(), unknown = qr.unknown.slice();
    for (let row = 30; row < 32; row++) for (let col = 18; col < qr.size - 18; col++) {
      const index = row * qr.size + col;
      bits[index] = 0;
      unknown[index] = 1;
    }
    expect(recoveredSeal(qr, bits, unknown)).toBe(qr.seal);
  });

  it("corrects unknown byte errors alongside known foreground erasures", () => {
    const qr = fixture();
    const bits = qr.bits.slice(), unknown = qr.unknown.slice();
    for (let row = 30; row < 32; row++) for (let col = 18; col < qr.size - 18; col++) {
      const index = row * qr.size + col;
      bits[index] = 0;
      unknown[index] = 1;
    }
    let corrupted = false;
    for (let row = 40; row < qr.size - 15 && !corrupted; row++) {
      for (let col = 28; col < qr.size - 15; col++) {
        if (qr.symbol.modules.isReserved(row, col)) continue;
        bits[row * qr.size + col] ^= 1; // Unmarked wrong codeword.
        corrupted = true;
        break;
      }
    }
    expect(corrupted).toBe(true);
    expect(recoveredSeal(qr, bits, unknown)).toBe(qr.seal);
  });

  it("fails closed when too many codewords are missing instead of fabricating data", () => {
    const qr = fixture();
    const bits = qr.bits.slice(), unknown = qr.unknown.slice();
    for (let row = 10; row < qr.size - 10; row++) for (let col = 10; col < qr.size - 10; col++) {
      const index = row * qr.size + col;
      bits[index] = 0;
      unknown[index] = 1;
    }
    expect(recoveredSeal(qr, bits, unknown)).toBeNull();
  });

  it("locates one misread known bit alongside many independently erased bits", () => {
    const qr = fixture(), data = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" });
    const masks = Uint8Array.from(data.codewords, (_, i) => 1 << ((i * 5 + Math.floor(i / 7)) % 8));
    const damaged = Uint8Array.from(data.codewords, (byte, i) => byte ^ masks[i]);
    // Every byte has a missing bit, so ordinary byte correction is exhausted.
    // One extra flipped bit lies outside the observed erasure mask.
    damaged[0] ^= masks[0] === 128 ? 1 : masks[0] << 1;
    expect(recoverBitErasedDataCodewords(damaged, data.version, 1, masks)).toBeNull();
    const corrected = recoverBitErasedDataCodewords(damaged, data.version, 1, masks,
      { allowSingleBitError: true });
    expect(Array.from(corrected ?? [])).toEqual(Array.from(data.bytes));
  });

  it("honors cancellation during unranked mixed bit-error and erasure recovery", () => {
    const qr = fixture(), data = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" });
    const masks = Uint8Array.from(data.codewords, (_, i) => 1 << ((i * 5 + Math.floor(i / 7)) % 8));
    const damaged = Uint8Array.from(data.codewords, (byte, i) => byte ^ masks[i]);
    damaged[0] ^= masks[0] === 128 ? 1 : masks[0] << 1;
    const original = damaged.slice();
    // Allow correction to begin, then cancel before its initial outlier
    // search can finish. This callback used to reach only ranked retries.
    let checks = 0;
    const corrected = recoverBitErasedDataCodewords(damaged, data.version, 1, masks,
      { allowSingleBitError: true, shouldContinue: () => ++checks <= 3 });
    expect(corrected).toBeNull();
    expect(checks).toBeGreaterThan(3);
    expect(damaged).toEqual(original);
  });

  it("does not start byte fallbacks after bit recovery has been cancelled", () => {
    const qr = fixture();
    let checks = 0;
    expect(readErasedQrMatrix(qr.bits, qr.unknown, qr.symbol.version, null, {
      allowSingleBitError: true, shouldContinue: () => ++checks === 1,
    })).toBeNull();
    expect(checks).toBeGreaterThan(1);
  });

  function twoBlockCodewords() {
    // Version 7/L has two equal blocks. Even/odd interleaved bytes identify
    // the blocks throughout both data and parity, independently of recovery.
    const symbol = QRCode.create("Independent parity-block correction", { version: 7, errorCorrectionLevel: "L" });
    const matrix = Array.from({ length: symbol.modules.size }, (_, row) =>
      Array.from({ length: symbol.modules.size }, (_, col) => Boolean(symbol.modules.get(row, col))));
    return codewordsFromMatrix(matrix, 7).codewords;
  }

  // Each 7/L block has 160 parity bits. Locating an unexpected error needs
  // at least 16 spare checks, even if a guess with fewer happens to work.
  // Known erasures alone can still be repaired below that threshold.
  it.each([15, 16, 17])("bounds the unmarked bit search with %i spare checks", spare => {
    const codewords = twoBlockCodewords();
    const expected = recoverErasedDataCodewords(codewords, 7, 1);
    expect(expected).not.toBeNull();
    const masks = new Uint8Array(codewords.length), damaged = codewords.slice();
    for (let bit = 0; bit < 160 - spare; bit++) {
      masks[2 * Math.floor(bit / 8)] |= 1 << (bit % 8);
    }
    for (let i = 0; i < masks.length; i++) damaged[i] ^= masks[i];
    const recover = () => recoverBitErasedDataCodewords(damaged, 7, 1, masks, { allowSingleBitError: true });
    expect(recover()).toEqual(expected);

    damaged[40] ^= 1; // Another first-block bit outside the known erasures.
    expect(recoverErasedDataCodewords(damaged, 7, 1)).toBeNull();
    expect(recoverBitErasedDataCodewords(damaged, 7, 1, masks)).toBeNull();
    if (spare < 16) expect(recover()).toBeNull();
    else expect(recover()).toEqual(expected);
  });

  // Erasing six bits in each of 24 first-block bytes leaves 16 checks.
  // Two possible unmarked errors (byte 76 bit 2 and byte 114 bit 3,
  // interleaved, counting from zero) now have identical residual syndromes.
  // Choosing the first or last match can silently return different data.
  it.each([
    [50, 1, true],
    [76, 4, false],
    [114, 8, false],
  ])("requires a unique unmarked bit correction at byte %i mask %i", (byte, mask, unique) => {
    const codewords = twoBlockCodewords();
    const expected = recoverErasedDataCodewords(codewords, 7, 1);
    expect(expected).not.toBeNull();
    const masks = new Uint8Array(codewords.length), damaged = codewords.slice();
    for (let i = 0; i < 48; i += 2) {
      masks[i] = 0x3f;
      damaged[i] ^= masks[i];
    }
    expect(recoverBitErasedDataCodewords(damaged, 7, 1, masks)).toEqual(expected);
    damaged[byte] ^= mask;
    expect(recoverErasedDataCodewords(damaged, 7, 1)).toBeNull();
    expect(recoverBitErasedDataCodewords(damaged, 7, 1, masks)).toBeNull();
    const result = recoverBitErasedDataCodewords(damaged, 7, 1, masks, { allowSingleBitError: true });
    if (unique) expect(result).toEqual(expected);
    else expect(result).toBeNull();
  });

  // Different regions can require different correction methods. Preserve
  // the already-corrected first block when the second needs the optional
  // deep retry for unmarked errors.
  it("combines bit-erasure and ordinary byte correction across different parity blocks", () => {
    const codewords = twoBlockCodewords();
    const expected = recoverErasedDataCodewords(codewords, 7, 1);
    const masks = new Uint8Array(codewords.length), damaged = codewords.slice();
    for (let i = 0; i < codewords.length; i += 2) {
      masks[i] = 1 << ((i * 5 + Math.floor(i / 7)) % 8);
      damaged[i] ^= masks[i];
    }
    damaged[1] ^= 0x53; damaged[3] ^= 0x91;
    expect(recoverErasedDataCodewords(damaged, 7, 1)).toBeNull();
    expect(recoverBitErasedDataCodewords(damaged, 7, 1, masks)).toBeNull();
    const corrected = recoverBitErasedDataCodewords(damaged, 7, 1, masks,
      { allowSingleBitError: true });
    expect(Array.from(corrected ?? [])).toEqual(Array.from(expected));
  });

  // Fail closed when the observations fit two different codewords, even
  // with fewer unknown bits than parity equations. Version 1/L has a single
  // block of 19 data bytes and 7 parity bytes. A and B differ by one data
  // bit, so revealing one differing parity bit decides between them.
  it("requires a unique solution for measured bit erasures", () => {
    function words(text) {
      const { modules } = QRCode.create(text, { version: 1, errorCorrectionLevel: "L" });
      const matrix = Array.from({ length: modules.size }, (_, row) =>
        Array.from({ length: modules.size }, (_, col) => Boolean(modules.get(row, col))));
      return codewordsFromMatrix(matrix, 1).codewords;
    }
    const a = words("A"), b = words("B");
    const missing = Uint8Array.from(a, (byte, i) => byte ^ b[i]);
    const observed = a.slice();
    expect(Array.from(missing.slice(0, 19))).toEqual([0, 0, 32, ...Array(16).fill(0)]);
    observed[2] = b[2];
    expect(recoverBitErasedDataCodewords(observed, 1, 1, missing)).toBeNull();
    const decidingBit = missing[19] & -missing[19];
    expect(decidingBit).not.toBe(0);
    missing[19] ^= decidingBit;
    expect(Array.from(recoverBitErasedDataCodewords(observed, 1, 1, missing))).toEqual(Array.from(a.slice(0, 19)));
    observed[19] ^= decidingBit;
    expect(Array.from(recoverBitErasedDataCodewords(observed, 1, 1, missing))).toEqual(Array.from(b.slice(0, 19)));
  });

  it("rejects multiple unmarked bit errors when no unique supported correction exists", () => {
    const qr = fixture(), data = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" });
    const masks = Uint8Array.from(data.codewords, (_, i) => 1 << ((i * 5 + Math.floor(i / 7)) % 8));
    const damaged = Uint8Array.from(data.codewords, (byte, i) => byte ^ masks[i]);
    // The first two data bytes of the same parity block, after interleave.
    for (const index of [0, EC_BLOCKS_BY_LEVEL[1][data.version]]) {
      damaged[index] ^= masks[index] === 128 ? 1 : masks[index] << 1;
    }
    expect(recoverBitErasedDataCodewords(damaged, data.version, 1, masks,
      { allowSingleBitError: true })).toBeNull();
  });

  // A whole byte under text can be less trustworthy than a byte with one
  // ambiguous module. Sum risk across each byte before spending parity.
  // Try the highest-risk bytes first so Berlekamp–Massey still has six
  // parity symbols for three unmarked errors in this block.
  it.each(["weighted", "tied", "missing", "truncated"])("recovers the exact transport bytes with %s erasure risks and intact decoys", mode => {
    const qr = fixture(), version = qr.symbol.version;
    const expected = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" }).bytes;
    const { firstBlock, blockCount } = firstBlockModules(qr);
    const parity = EC_CODEWORDS_BY_LEVEL[1][version] / blockCount;
    const bits = qr.bits.slice(), unknown = qr.unknown.slice(), confidence = new Uint8Array(bits.length);
    // With equal risks the earlier local positions win. With measured risks
    // the later damaged bytes must outrank the earlier intact ones.
    const start = mode === "tied" ? 0 : parity;
    const measured = mode === "weighted" || mode === "tied";
    for (let byte = 0; byte < 2 * parity; byte++) {
      const damaged = byte >= start && byte < start + parity - 6;
      for (let bit = 0; bit < 8; bit++) {
        const at = firstBlock[8 * byte + bit];
        if (damaged) bits[at] ^= 1;
        if (damaged || measured || bit === 0) unknown[at] = 1;
        // One strong decoy sample must not outweigh eight weaker ones.
        // Without a complete score map, only the erasure mask is usable.
        if (damaged || mode === "tied") confidence[at] = 3;
        else if (measured) confidence[at] = bit === 0 ? 9 : 1;
        else if (bit === 0) confidence[at] = 30;
      }
    }
    for (let i = 0; i < 3; i++) bits[firstBlock[8 * (2 * parity + i)]] ^= 1;
    const scores = mode === "missing" ? null : mode === "truncated" ? confidence.subarray(0, -1) : confidence;
    const read = allowRankedErasures => readErasedQrMatrix(bits, unknown, version, scores, { allowRankedErasures });
    expect(read(false)).toBeNull();
    const recovered = read(true);
    expect(recovered?.interleavedErasures).toBe(2 * parity);
    expect(Array.from(recovered.dataCodewords)).toEqual(Array.from(expected));
  });

  // Reliability is indexed by module. A partial or oversized map must
  // fail even when ordinary decoding could recover a clean symbol.
  it("requires exactly one reliability value per module before accepting a ranked read", () => {
    const { bits, unknown, symbol, seal } = fixture();
    const read = length => readErasedQrMatrix(bits, unknown, symbol.version, null,
      { bitReliability: new Float32Array(length) });
    expect(read(bits.length - 1)).toBeNull();
    expect(read(bits.length + 1)).toBeNull();
    const expected = createQRedQrData(seal, { errorCorrectionLevel: "L" }).bytes;
    expect(Array.from(read(bits.length)?.dataCodewords ?? [])).toEqual(Array.from(expected));
  });

  it("recovers the complete payload when weak observations exceed the parity budget", () => {
    const qr = fixture(), bits = qr.bits.slice(), unknown = qr.unknown.slice();
    const reliability = new Float32Array(bits.length).fill(1);
    let seed = 12345;
    for (let i = 0; i < bits.length; i++) {
      if (qr.symbol.modules.isReserved(Math.floor(i / qr.size), i % qr.size)) continue;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const sample = seed >>> 24;
      if (sample >= 70) continue;
      unknown[i] = 1;
      reliability[i] = sample / 300;
      if (sample < 20 && (seed & 1)) bits[i] ^= 1;
    }
    expect(readErasedQrMatrix(bits, unknown, qr.symbol.version, null, { allowRankedErasures: false })).toBeNull();
    const recovered = readErasedQrMatrix(bits, unknown, qr.symbol.version, null, { bitReliability: reliability });
    expect(qredPayloadFromScanResult(recovered && {
      data: "", binaryData: bytePayloadFromCodewords(recovered.dataCodewords, qr.symbol.version), version: qr.symbol.version,
    })).toBe(qr.seal);
  });

  function rankedOutlierFixture(offsets) {
    const qr = fixture(), version = qr.symbol.version, bits = qr.bits.slice();
    const unknown = new Uint8Array(bits.length), reliability = new Float32Array(bits.length).fill(1);
    const { firstBlock, blockCount } = firstBlockModules(qr);
    // Spread erased bits over enough codewords to exhaust ordinary byte correction.
    const weak = firstBlock.filter((_, i) => i % 8 === 0).slice(0, 70);
    for (const at of weak) { bits[at] ^= 1; unknown[at] = 1; reliability[at] = .02; }
    const equations = 8 * EC_CODEWORDS_BY_LEVEL[1][version] / blockCount;
    const erasedCount = equations - 48;
    const ranked = [...weak, ...firstBlock.filter(at => !unknown[at])];
    for (const offset of offsets) bits[ranked[erasedCount + offset]] ^= 1;
    for (const [rank, at] of ranked.slice(0, erasedCount + 230).entries()) {
      if (unknown[at]) continue;
      unknown[at] = 1; reliability[at] = 1 + rank / ranked.length;
    }
    const decode = (rankedOutliers, shouldContinue) => readErasedQrMatrix(bits, unknown, version, null,
      { bitReliability: reliability, rankedOutliers, shouldContinue });
    return { qr, version, decode };
  }

  // Offsets start after the first erasure budget (48 spare checks).
  // The pair search needs 32 checks, so its last retry erases 16 more
  // bits and can reach offset 16 + 191. At least one error must be in
  // that window. Triples need 48 checks and two errors in offsets 0–47.
  // Widening either window spends extra work guessing at reliable bits.
  // Offset 300 lies outside the ranked list and still needs correction.
  it.each([
    { offsets: [26, 41], recover: true },
    { offsets: [26, 41, 300], recover: true },
    { offsets: [26, 41, 300, 420], recover: false },
    { offsets: [207, 300], recover: true },
    { offsets: [208, 300], recover: false },
    { offsets: [26, 47, 300], recover: true },
    { offsets: [26, 48, 300], recover: false },
  ])("checks the parity evidence for misread bits at offsets $offsets", ({ offsets, recover }) => {
    const { qr, version, decode } = rankedOutlierFixture(offsets);
    expect(decode(false)).toBeNull();
    const fixed = decode(true);
    if (!recover) { expect(fixed).toBeNull(); return; }
    expect(qredPayloadFromScanResult(fixed && { data: "", version,
      binaryData: bytePayloadFromCodewords(fixed.dataCodewords, version) })).toBe(qr.seal);
  });

  // Offset 0 becomes a known erasure on the retry with 32 spare checks.
  // With offset 420, two different pairs satisfy every remaining check.
  // Accepting the first or last match can silently return the wrong bytes.
  // Moving that error one bit gives the decoder a unique repair.
  it.each([
    { offsets: [0, 144, 420], unique: false },
    { offsets: [0, 181, 420], unique: false },
    { offsets: [0, 144, 421], unique: true },
  ])("requires a unique ranked pair at offsets $offsets", ({ offsets, unique }) => {
    const { qr, decode } = rankedOutlierFixture(offsets);
    expect(decode(false)).toBeNull();
    const result = decode(true);
    if (unique) {
      const expected = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" }).bytes;
      expect(Array.from(result?.dataCodewords ?? [])).toEqual(Array.from(expected));
    } else {
      expect(result).toBeNull();
    }
  });

  // These two version 7-L symbols differ in one payload bit and its parity.
  // Erase all but six of their differing modules. Flipping either half of
  // those six leaves a reading three bits from both possible repairs.
  it.each(["first triple", "second triple", "unique"])("requires a unique ranked triple (%s)", kind => {
    const makeSymbol = text => QRCode.create([{ data: text, mode: "byte" }],
      { version: 7, errorCorrectionLevel: "L", maskPattern: 0 });
    const symbol = makeSymbol("Fictional receipt 0"), other = makeSymbol("Fictional receipt 1");
    const bits = Uint8Array.from(symbol.modules.data);
    const { firstBlock } = firstBlockModules({ symbol, size: symbol.modules.size });
    const different = firstBlock.filter(i => bits[i] !== other.modules.data[i]);
    const same = firstBlock.filter(i => bits[i] === other.modules.data[i]);
    const six = different.slice(0, 6);
    const erased = different.slice(6);

    // Leave 48 of the 160 parity checks for the triple search. Keep the
    // six bits outside subsequent erasure budgets. One competing triple has
    // its third bit outside the ranking and must still count as a match.
    const fillerCount = 112 - erased.length;
    expect(fillerCount).toBeGreaterThanOrEqual(0);
    erased.push(...same.slice(0, fillerCount));
    const padding = same.slice(fillerCount, fillerCount + 25);
    const ranked = [...erased, ...padding.slice(0, 24), ...six.slice(0, 5)];
    const unknown = new Uint8Array(bits.length), scores = new Float32Array(bits.length);
    ranked.forEach((i, rank) => { unknown[i] = 1; scores[i] = rank + 1; });
    for (let k = 0; k < erased.length; k += 2) bits[erased[k]] ^= 1;
    const errors = {
      "first triple": [six[0], six[1], six[4]],
      "second triple": [six[2], six[3], six[5]],
      unique: [six[0], six[1], padding[24]],
    };
    for (const i of errors[kind]) bits[i] ^= 1;

    const decode = rankedOutliers => readErasedQrMatrix(bits, unknown, 7, null,
      { bitReliability: scores, rankedOutliers });
    expect(decode(false)).toBeNull();
    const result = decode(true);
    if (kind === "unique") {
      const expected = readErasedQrMatrix(symbol.modules.data, new Uint8Array(bits.length), 7);
      expect(expected).not.toBeNull();
      expect(result?.dataCodewords).toEqual(expected.dataCodewords);
    } else {
      expect(result).toBeNull();
    }
  });

  // A 32-bit lookup can match a different pair or triple. Confirm every
  // residual equation before counting a match. A false pair suppresses
  // the triple search and a false triple makes the real one look ambiguous.
  // The final syndrome check alone cannot recover a discarded candidate.
  it.each([
    // The two signatures below are -1213535792 and 1432350164,
    // respectively, using the first 32 of the 48 remaining checks.
    { collision: "pair", offsets: [22, 25, 659] },
    { collision: "triple", offsets: [30, 41, 54] },
  ])("recovers the exact bytes despite a competing $collision signature", ({ offsets }) => {
    const { qr, decode } = rankedOutlierFixture(offsets);
    const expected = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" }).bytes;
    expect(decode(false)).toBeNull();
    expect(Array.from(decode(true)?.dataCodewords ?? [])).toEqual(Array.from(expected));
  });

  // Don't let a long elimination or outlier search run through the scan
  // deadline. Use a poll budget instead of wall time. This version 19-L
  // block has 1,128 columns, 176 pivots and 952 remaining observations.
  // Require at least one poll per 32 columns, per 16 pivots and per
  // outer search iteration, without fixing the total callback count.
  const singlePolls = Math.ceil(1128 / 32) + 176 / 16 + Math.ceil(952 / 32);
  const pairPolls = singlePolls + Math.ceil(952 / 32) + 192;
  it.each([
    { offsets: [26], deadline: Math.ceil(1128 / 32) + 8 },
    { offsets: [26], deadline: singlePolls },
    { offsets: [26, 41], deadline: pairPolls },
    { offsets: [26, 41, 300], deadline: pairPolls + 48 },
  ])("honors a $deadline-poll deadline while locating $offsets", ({ offsets, deadline }) => {
    const { qr, decode } = rankedOutlierFixture(offsets);
    const expected = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" }).bytes;
    expect(Array.from(decode(true, () => true)?.dataCodewords ?? [])).toEqual(Array.from(expected));
    let polls = 0;
    expect(decode(true, () => ++polls < deadline)).toBeNull();
    expect(polls).toBeGreaterThanOrEqual(deadline);
    // The outer budget loop may check once before attempting another solve.
    expect(polls).toBeLessThanOrEqual(deadline + 1);
  });

  // Reserve at least 24 binary parity checks to detect inconsistent readings.
  // With pair retries disabled, the remaining equations can locate one
  // additional error. Spending one more check would also accept the second.
  it("holds back 24 checks when ranking weak bits within a parity block", () => {
    const qr = fixture(), version = qr.symbol.version;
    const { firstBlock, blockCount } = firstBlockModules(qr);
    const budget = 8 * EC_CODEWORDS_BY_LEVEL[1][version] / blockCount - 24;
    const bits = qr.bits.slice(), unknown = qr.unknown.slice(), bitReliability = new Float32Array(bits.length);
    for (let i = 0; i < budget + 2; i++) {
      const at = firstBlock[i];
      unknown[at] = 1;
      bitReliability[at] = i + 1;
      if (i <= budget) bits[at] ^= 1;
    }
    const read = () => readErasedQrMatrix(bits, unknown, version, null, { bitReliability, rankedOutliers: false });
    const expected = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" }).bytes;
    expect(Array.from(read()?.dataCodewords ?? [])).toEqual(Array.from(expected));
    bits[firstBlock[budget + 1]] ^= 1;
    expect(read()).toBeNull();
  });

  // A new reading may only train on cells from complete, parity-checked
  // blocks. The lost block and the public QR patterns supply no labels.
  it("reapplies the QR mask to corrected bits and retries only the missing block once", () => {
    const qr = fixture(), version = qr.symbol.version;
    const { firstBlock } = firstBlockModules(qr);
    const bits = qr.bits.slice(), unknown = qr.unknown.slice().fill(1);
    for (let i = 0; i < 48; i++) bits[firstBlock[i * 8]] ^= 1;
    const neighbor = qr.size ** 2 - 1 - 4 * qr.size;
    bits[neighbor] ^= 1;
    const read = (calibrate, shouldContinue) => readErasedQrMatrix(bits, unknown, version, null, {
      bitReliability: new Float32Array(bits.length).fill(1), rankedOutliers: true, calibrate, shouldContinue,
    });
    expect(read()).toBeNull();
    let calls = 0;
    const result = read(labels => {
      calls++;
      expect(labels[0]).toBe(-1);
      expect(labels[neighbor]).toBe(qr.bits[neighbor]);
      expect(firstBlock.slice(0, 48 * 8).every(i => labels[i] === -1)).toBe(true);
      // Reverse already-corrected blocks so rereading them would corrupt the payload.
      return Float32Array.from(qr.bits, (bit, i) => (bit ? -1 : 1) * (labels[i] === -1 ? 1 : -1));
    });
    expect(calls).toBe(1);
    expect(Array.from(result.dataCodewords)).toEqual(Array.from(createQRedQrData(qr.seal, { errorCorrectionLevel: "L" }).bytes));
    let cancelled = false;
    expect(read(() => {
      cancelled = true;
      return Float32Array.from(qr.bits, bit => bit ? -1 : 1);
    }, () => !cancelled)).toBeNull();
    expect(cancelled).toBe(true);
  });

  it("stops ranked bit recovery when its caller cancels", () => {
    const qr = fixture();
    expect(readErasedQrMatrix(qr.bits, qr.unknown, qr.symbol.version, null,
      { bitReliability: new Float32Array(qr.bits.length), shouldContinue: () => false })).toBeNull();
  });

  // Spending a full parity budget on guessed bytes can produce another valid
  // RS codeword. A foreground-resistant retry must yield to the next measured
  // grid instead of stopping at a wrong reading before signature verification.
  it("does not substitute guessed byte erasures when the measured grid has no usable data", () => {
    const qr = fixture(), bits = qr.bits.slice();
    for (let row = 0; row < qr.size; row++) for (let col = 0; col < qr.size; col++) {
      if (!qr.symbol.modules.isReserved(row, col) && (row * 31 + col * 11) % 7 < 3)
        bits[row * qr.size + col] ^= 1;
    }
    const unknown = new Uint8Array(bits.length).fill(1);
    const guessed = readErasedQrMatrix(bits, unknown, qr.symbol.version, null,
      { allowSingleBitError: true, allowRankedErasures: true });
    const original = createQRedQrData(qr.seal, { errorCorrectionLevel: "L" });
    expect(guessed).not.toBeNull();
    expect(guessed.dataCodewords).toHaveLength(original.bytes.length);
    expect(Array.from(guessed.dataCodewords)).not.toEqual(Array.from(original.bytes));
    expect(readErasedQrMatrix(bits, unknown, qr.symbol.version, null,
      { allowSingleBitError: true, allowRankedErasures: false })).toBeNull();
    expect(readErasedQrMatrix(bits, unknown, qr.symbol.version, null,
      { bitReliability: new Float32Array(bits.length) })).toBeNull();
  });
});

// Reed-Solomon erasure recovery for QRed's page-aligned QR matrix decoder.
// Unlike unknown bit errors, confidently identified opaque foreground can
// supply erasure positions: the location of missing information is known.
// This module NEVER bypasses QR parity, document digest or Ed25519 validation.
import Utils from "qrcode/lib/core/utils";
import ECCode from "qrcode/lib/core/error-correction-code";
import ECLevel from "qrcode/lib/core/error-correction-level";
import { codewordsFromMatrix, functionMask } from "./qrLowLevel.js";

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
let value = 1;
for (let i = 0; i < 255; i++) {
  EXP[i] = value;
  LOG[value] = i;
  value <<= 1;
  if (value & 256) value ^= 0x11d;
}
for (let i = 255; i < EXP.length; i++) EXP[i] = EXP[i - 255];
const multiply = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
const power = n => EXP[((n % 255) + 255) % 255];
const inverse = a => a ? EXP[255 - LOG[a]] : 0;

function syndromes(block, parityBytes) {
  const result = new Uint8Array(parityBytes);
  for (let k = 0; k < parityBytes; k++) {
    const alpha = power(k);
    let remainder = 0;
    for (const byte of block) remainder = multiply(remainder, alpha) ^ byte;
    result[k] = remainder;
  }
  return result;
}


// Remove known erasure contributions from the syndromes before locating any
// additional unknown-position errors. Multiplying the syndrome sequence by
// (x + alpha^(N-1-position)) cancels that erasure's contribution.
function withoutKnownErasures(syndrome, locations, length) {
  const values = Array.from(syndrome);
  for (const position of locations) {
    const factor = power(length - 1 - position);
    for (let i = 0; i < values.length - 1; i++) {
      values[i] = multiply(values[i], factor) ^ values[i + 1];
    }
    values.pop();
  }
  return values;
}

// Berlekamp-Massey determines the few remaining unknown error locations;
// once ALL locations are known, the same Vandermonde solver recovers bytes.
function unknownErrors(syndrome, erasures, length, parityBytes) {
  const residual = withoutKnownErasures(syndrome, erasures, length);
  let locator = [1], previous = [1], degree = 0, shift = 1, last = 1;
  for (let step = 0; step < residual.length; step++) {
    let discrepancy = residual[step];
    for (let i = 1; i <= degree; i++) {
      discrepancy ^= multiply(locator[i] ?? 0, residual[step - i]);
    }
    if (!discrepancy) { shift++; continue; }
    const old = locator.slice(), scale = multiply(discrepancy, inverse(last));
    while (locator.length < previous.length + shift) locator.push(0);
    for (let i = 0; i < previous.length; i++) {
      locator[i + shift] ^= multiply(scale, previous[i]);
    }
    if (2 * degree <= step) {
      degree = step + 1 - degree;
      previous = old; last = discrepancy; shift = 1;
    } else shift++;
  }
  if (2 * degree + erasures.size > parityBytes) return null;
  if (!degree) return [];
  const evaluate = x => locator.reduceRight((acc, coefficient) => multiply(acc, x) ^ coefficient, 0);
  const errors = [];
  for (let position = 0; position < length; position++) {
    if (erasures.has(position)) continue;
    if (!evaluate(power(-(length - 1 - position)))) errors.push(position);
  }
  return errors.length === degree ? errors : null;
}

function solveErasures(block, erasures, parityBytes) {
  const output = Uint8Array.from(block);
  const syndrome = syndromes(output, parityBytes);
  if (syndrome.every(value => value === 0)) return output;
  if (erasures.size > parityBytes) return null;
  const errors = unknownErrors(syndrome, erasures, output.length, parityBytes);
  if (errors === null) return null;
  const count = erasures.size + errors.length;
  if (!count || count > parityBytes) return null;
  const positions = [...erasures, ...errors].sort((a, b) => a - b);
  // Vandermonde system over GF(256):
  // S_i = SUM(delta_j * alpha^(i * (N - 1 - position_j))).
  // Erasure positions are codeword indices, NOT module indices.
  const matrix = Array.from({ length: count }, (_, row) =>
    [...positions.map(position => power(row * (output.length - 1 - position))), syndrome[row]]);
  for (let col = 0; col < count; col++) {
    let pivot = col;
    while (pivot < count && !matrix[pivot][col]) pivot++;
    if (pivot === count) return null;
    [matrix[col], matrix[pivot]] = [matrix[pivot], matrix[col]];
    const inv = inverse(matrix[col][col]);
    for (let k = col; k <= count; k++) matrix[col][k] = multiply(matrix[col][k], inv);
    for (let row = 0; row < count; row++) {
      if (row === col) continue;
      const factor = matrix[row][col];
      if (!factor) continue;
      for (let k = col; k <= count; k++) matrix[row][k] ^= multiply(factor, matrix[col][k]);
    }
  }
  positions.forEach((position, index) => { output[position] ^= matrix[index][count]; });
  return syndromes(output, parityBytes).every(value => value === 0) ? output : null;
}

function blockLayout(version, ecLevelBits) {
  const ecLevel = [ECLevel.M, ECLevel.L, ECLevel.H, ECLevel.Q][ecLevelBits];
  if (!ecLevel || version < 1 || version > 40) return null;
  const total = Utils.getSymbolTotalCodewords(version);
  const parity = ECCode.getTotalCodewordsCount(version, ecLevel);
  const blockCount = ECCode.getBlocksCount(version, ecLevel);
  if (!total || !parity || !blockCount || parity % blockCount) return null;
  const data = total - parity, largeBlocks = total % blockCount;
  const smallBlocks = blockCount - largeBlocks;
  const smallDataSize = Math.floor(data / blockCount);
  const parityPerBlock = parity / blockCount;
  const sizes = Array.from({ length: blockCount }, (_, index) =>
    smallDataSize + (index >= smallBlocks ? 1 : 0));
  return { total, sizes, parityPerBlock };
}

function separateBlocks(codewords, info) {
  const blocks = info.sizes.map(size => new Uint8Array(size + info.parityPerBlock));
  const indexes = blocks.map(block => new Array(block.length));
  let cursor = 0;
  for (let offset = 0; offset < Math.max(...info.sizes); offset++) {
    for (let block = 0; block < blocks.length; block++) {
      if (offset >= info.sizes[block]) continue;
      blocks[block][offset] = codewords[cursor];
      indexes[block][offset] = cursor++;
    }
  }
  for (let offset = 0; offset < info.parityPerBlock; offset++) {
    for (let block = 0; block < blocks.length; block++) {
      const position = info.sizes[block] + offset;
      blocks[block][position] = codewords[cursor];
      indexes[block][position] = cursor++;
    }
  }
  return { blocks, indexes };
}

function dataFromBlocks(blocks, sizes) {
  const data = new Uint8ClampedArray(sizes.reduce((sum, length) => sum + length, 0));
  let offset = 0;
  for (let i = 0; i < blocks.length; i++) {
    data.set(blocks[i].subarray(0, sizes[i]), offset);
    offset += sizes[i];
  }
  return data;
}

export function recoverErasedDataCodewords(codewords, version, ecLevelBits, interleavedErasures = new Set()) {
  const info = blockLayout(version, ecLevelBits);
  if (!info || codewords.length < info.total) return null;
  const { blocks, indexes } = separateBlocks(codewords, info);
  const corrected = [];
  for (let i = 0; i < blocks.length; i++) {
    const positions = new Set(indexes[i].flatMap((global, local) =>
      interleavedErasures.has(global) ? [local] : []));
    const fixed = solveErasures(blocks[i], positions, info.parityPerBlock);
    if (!fixed) return null;
    corrected.push(fixed);
  }
  return dataFromBlocks(corrected, info.sizes);
}

export function recoverRankedErasedCodewords(codewords, version, ecLevelBits, riskScores) {
  const info = blockLayout(version, ecLevelBits);
  if (!info || codewords.length < info.total || riskScores.length < info.total) return null;
  const { blocks, indexes } = separateBlocks(codewords, info);
  const corrected = [];
  for (let i = 0; i < blocks.length; i++) {
    const candidates = indexes[i].map((global, local) => ({ local, risk: riskScores[global] || 0 }))
      .filter(item => item.risk > 0)
      .sort((a, b) => b.risk - a.risk || a.local - b.local);
    const ec = info.parityPerBlock, total = candidates.length;
    const budgets = [...new Set([
      Math.min(total, ec - 6), Math.min(total, ec - 8),
      Math.min(total, ec - 4), Math.min(total, ec - 10),
      Math.min(total, Math.floor(total * 0.7)),
      Math.min(total, ec - 2), Math.min(total, ec),
      Math.min(total, ec - 12), 0,
    ].filter(value => value >= 0))];
    let fixed = null;
    for (const size of budgets) {
      const positions = new Set(candidates.slice(0, size).map(item => item.local));
      fixed = solveErasures(blocks[i], positions, ec);
      if (fixed) break;
    }
    if (!fixed) return null;
    corrected.push(fixed);
  }
  return dataFromBlocks(corrected, info.sizes);
}

// Solve QR parity directly for missing *bits*, not entire codewords.
// A one-bit occlusion costs one GF(2) unknown rather than one GF(256) byte.
// QR's thirty parity symbols per RS block provide 240 binary constraints.
function solveBitErasures(block, erasedBits, parityBytes) {
  const syndrome = syndromes(block, parityBytes);
  if (syndrome.every(value => value === 0)) return Uint8Array.from(block);
  const count = erasedBits.length;
  const equations = parityBytes * 8;
  if (!count || count > equations) return null;
  const words = Math.ceil((count + 1) / 32);
  const rows = Array.from({ length: equations }, () => new Uint32Array(words));
  const rhsWord = count >>> 5, rhsBit = (1 << (count & 31));
  for (let k = 0; k < parityBytes; k++) {
    for (let bit = 0; bit < 8; bit++) {
      if (syndrome[k] & (1 << bit)) rows[k * 8 + bit][rhsWord] |= rhsBit;
    }
  }
  for (let i = 0; i < count; i++) {
    const { position, mask } = erasedBits[i];
    const word = i >>> 5, bitFlag = 1 << (i & 31);
    const exponent = block.length - 1 - position;
    for (let k = 0; k < parityBytes; k++) {
      const contribution = multiply(mask, power(k * exponent));
      for (let bit = 0; bit < 8; bit++) {
        if (contribution & (1 << bit)) rows[k * 8 + bit][word] |= bitFlag;
      }
    }
  }
  const bitAt = (row, index) => Boolean(row[index >>> 5] & (1 << (index & 31)));
  let pivotRow = 0;
  for (let col = 0; col < count; col++) {
    let selected = pivotRow;
    while (selected < equations && !bitAt(rows[selected], col)) selected++;
    if (selected === equations) return null;
    [rows[pivotRow], rows[selected]] = [rows[selected], rows[pivotRow]];
    for (let row = pivotRow + 1; row < equations; row++) {
      if (!bitAt(rows[row], col)) continue;
      for (let word = 0; word < words; word++) rows[row][word] ^= rows[pivotRow][word];
    }
    pivotRow++;
  }
  for (let row = count; row < equations; row++) {
    if (bitAt(rows[row], count)) return null; // Inconsistent with observed bits.
  }
  const corrections = new Uint8Array(count);
  for (let i = count - 1; i >= 0; i--) {
    let value = Number(bitAt(rows[i], count));
    for (let col = i + 1; col < count; col++) {
      if (corrections[col] && bitAt(rows[i], col)) value ^= 1;
    }
    corrections[i] = value;
  }
  const corrected = Uint8Array.from(block);
  erasedBits.forEach(({ position, mask }, i) => {
    if (corrections[i]) corrected[position] ^= mask;
  });
  return syndromes(corrected, parityBytes).every(value => value === 0) ? corrected : null;
}

// Eliminate the uncertain bits, then find which measured columns reproduce
// the remaining syndrome. Ranked photo retries can test pairs and triples
// when enough independent parity checks remain to reject ambiguous solutions.
function solveBitErasuresWithOutliers(block, erasedBits, parityBytes, ranked = null, shouldContinue = () => true) {
  if (!shouldContinue()) return null;
  const count = erasedBits.length, equations = parityBytes * 8;
  // Keep spare parity constraints for locating the unexpected error. The
  // ordinary erasure-only solver handles consistent systems separately.
  if (!count || equations - count < 16) return null;
  const erasedMasks = new Uint8Array(block.length);
  for (const { position, mask } of erasedBits) erasedMasks[position] |= mask;
  const variables = ranked ? ranked.slice() : [...erasedBits];
  if (ranked) {
    // Keep remaining measured bits in confidence order, then cover any bits
    // excluded from the ranking so ambiguity checks account for them too.
    for (const { position, mask } of ranked) erasedMasks[position] |= mask;
  }
  for (let position = 0; position < block.length; position++) {
    for (let bit = 0; bit < 8; bit++) {
      const mask = 1 << bit;
      if (!(erasedMasks[position] & mask)) variables.push({ position, mask });
    }
  }
  const total = variables.length, words = Math.ceil((total + 1) / 32);
  const rows = Array.from({ length: equations }, () => new Uint32Array(words));
  const syndrome = syndromes(block, parityBytes);
  const bitAt = (row, index) => Boolean(row[index >>> 5] & (1 << (index & 31)));
  for (let k = 0; k < parityBytes; k++) {
    for (let bit = 0; bit < 8; bit++) {
      if (syndrome[k] & (1 << bit)) rows[k * 8 + bit][total >>> 5] |= 1 << (total & 31);
    }
  }
  for (let col = 0; col < total; col++) {
    if ((col & 31) === 0 && !shouldContinue()) return null;
    const { position, mask } = variables[col];
    for (let k = 0; k < parityBytes; k++) {
      const contribution = multiply(mask, power(k * (block.length - 1 - position)));
      for (let bit = 0; bit < 8; bit++) {
        if (contribution & (1 << bit)) rows[k * 8 + bit][col >>> 5] |= 1 << (col & 31);
      }
    }
  }
  for (let col = 0; col < count; col++) {
    if ((col & 15) === 0 && !shouldContinue()) return null;
    let pivot = col;
    while (pivot < equations && !bitAt(rows[pivot], col)) pivot++;
    if (pivot === equations) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    for (let row = col + 1; row < equations; row++) {
      if (!bitAt(rows[row], col)) continue;
      for (let word = 0; word < words; word++) rows[row][word] ^= rows[col][word];
    }
  }
  const residual = rows.slice(count);
  if (residual.every(row => !bitAt(row, total))) return null;
  let outliers = null;
  const consistent = cols => residual.every(row =>
    cols.reduce((value, col) => value ^ Number(bitAt(row, col)), Number(bitAt(row, total))) === 0);
  for (let col = count; col < total; col++) {
    if ((col & 31) === 0 && !shouldContinue()) return null;
    if (!consistent([col])) continue;
    if (outliers) return null;
    outliers = [col];
  }
  if (!outliers && ranked && residual.length >= 32) {
    // Index 32 parity checks for a complementary column. Search pairs with
    // at least one low-confidence observation, rejecting multiple matches.
    const signatureRows = residual.slice(0, 32);
    const signature = col => signatureRows.reduce((v, row, b) => v | (Number(bitAt(row, col)) << b), 0);
    const target = signature(total), signatures = new Int32Array(total), bySignature = new Map();
    for (let col = count; col < total; col++) {
      if ((col & 31) === 0 && !shouldContinue()) return null;
      const key = signatures[col] = signature(col);
      const previous = bySignature.get(key);
      if (previous) previous.push(col);
      else bySignature.set(key, [col]);
    }
    for (let a = count; a < Math.min(count + 192, ranked.length); a++) {
      if (!shouldContinue()) return null;
      for (const b of bySignature.get(target ^ signatures[a]) || []) {
        if (b <= a || !consistent([a, b])) continue;
        if (outliers) return null;
        outliers = [a, b];
      }
    }
    if (!outliers && residual.length >= 48) {
      // Try two of the next 48 least reliable bits. Each pair determines
      // the signature of the third, which may be anywhere in this block.
      // This costs at most 1,128 lookups.
      const limit = Math.min(count + 48, ranked.length);
      for (let a = count; a < limit; a++) {
        if (!shouldContinue()) return null;
        const remainder = target ^ signatures[a];
        for (let b = a + 1; b < limit; b++) {
          const matches = bySignature.get(remainder ^ signatures[b]);
          if (!matches) continue;
          for (const c of matches) {
            if (c <= b || !consistent([a, b, c])) continue;
            if (outliers) return null;
            outliers = [a, b, c];
          }
        }
      }
    }
  }
  if (!outliers) return null;
  const corrections = new Uint8Array(count);
  for (let row = count - 1; row >= 0; row--) {
    let value = Number(bitAt(rows[row], total));
    for (const col of outliers) value ^= Number(bitAt(rows[row], col));
    for (let col = row + 1; col < count; col++) {
      if (corrections[col] && bitAt(rows[row], col)) value ^= 1;
    }
    corrections[row] = value;
  }
  const corrected = Uint8Array.from(block);
  for (const col of outliers) corrected[variables[col].position] ^= variables[col].mask;
  erasedBits.forEach(({ position, mask }, index) => {
    if (corrections[index]) corrected[position] ^= mask;
  });
  return syndromes(corrected, parityBytes).every(value => value === 0) ? corrected : null;
}

// The input is one bit mask per interleaved QR codeword, with bit 7 the
// leftmost bit. No source document or expected payload enters this process.
export function recoverBitErasedDataCodewords(codewords, version, ecLevelBits, interleavedBitMasks,
  { allowSingleBitError = false, shouldContinue = () => true } = {}) {
  const info = blockLayout(version, ecLevelBits);
  if (!info || codewords.length < info.total || interleavedBitMasks.length < info.total) return null;
  const { blocks, indexes } = separateBlocks(codewords, info);
  const corrected = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!shouldContinue()) return null;
    const missing = [];
    for (let position = 0; position < indexes[i].length; position++) {
      const mask = interleavedBitMasks[indexes[i][position]];
      for (let bit = 0; bit < 8; bit++) {
        if (mask & (1 << bit)) missing.push({ position, mask: 1 << bit });
      }
    }
    let fixed = solveBitErasures(blocks[i], missing, info.parityPerBlock);
    if (!fixed && allowSingleBitError) {
      if (!shouldContinue()) return null;
      fixed = solveErasures(blocks[i], new Set(), info.parityPerBlock) ||
        solveBitErasuresWithOutliers(blocks[i], missing, info.parityPerBlock, null, shouldContinue);
    }
    if (!fixed) return null;
    corrected.push(fixed);
  }
  return dataFromBlocks(corrected, info.sizes);
}

// Use the same QR zig-zag order for every kind of uncertainty.
function visitDataBits(version, visit) {
  const size = 17 + 4 * version, reserved = functionMask(size, version);
  let bit = 0, upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let offset = 0; offset < size; offset++) {
      const row = upward ? size - 1 - offset : offset;
      for (const col of [right, right - 1]) {
        if (!reserved[row][col]) visit(bit++, row * size + col);
      }
    }
    upward = !upward;
  }
}

function moduleBitErasureMasks(unknown, version, codewordCount) {
  const masks = new Uint8Array(codewordCount);
  visitDataBits(version, (bit, index) => {
    if ((bit >>> 3) < masks.length && unknown[index]) masks[bit >>> 3] |= 1 << (7 - (bit & 7));
  });
  return masks;
}

export function codewordErasureIndexes(unknown, version) {
  const size = 17 + 4 * version, erased = new Set();
  if (!unknown || unknown.length !== size * size) return erased;
  visitDataBits(version, (bit, index) => { if (unknown[index]) erased.add(bit >>> 3); });
  return erased;
}

// The same parity checks apply to both readings of a photographed symbol.
function solveRankedBlock(block, indexes, parity, scores, shouldContinue, rankedOutliers) {
  const ordinary = solveErasures(block, new Set(), parity);
  if (ordinary) return ordinary;
  const candidates = [];
  indexes.forEach((global, position) => {
    for (let k = 0; k < 8; k++) {
      const score = scores[global * 8 + k];
      if (Number.isFinite(score)) candidates.push({ position, mask: 128 >> k, score });
    }
  });
  candidates.sort((a, b) => a.score - b.score);
  const budgets = new Set([48, 32, 24].map(spare => Math.min(candidates.length, parity * 8 - spare)));
  for (const count of budgets) {
    if (count <= 0) continue;
    if (!shouldContinue()) return null;
    const missing = candidates.slice(0, count);
    const fixed = solveBitErasures(block, missing, parity) ||
      solveBitErasuresWithOutliers(block, missing, parity, rankedOutliers ? candidates : null, shouldContinue);
    if (fixed) return fixed;
  }
  return null;
}

function recoverRankedBits(codewords, version, ecLevel, bits, unknown, options, shouldContinue) {
  const { bitReliability, rankedOutliers, calibrate } = options;
  const layout = blockLayout(version, ecLevel);
  if (!layout || codewords.length < layout.total || bitReliability.length !== unknown.length) return null;
  const scores = new Float32Array(layout.total * 8).fill(Infinity);
  const modules = calibrate && new Uint16Array(scores.length);
  visitDataBits(version, (bit, index) => {
    if (bit >= scores.length) return;
    if (modules) modules[bit] = index;
    if (unknown[index]) scores[bit] = bitReliability[index];
  });
  const { blocks, indexes } = separateBlocks(codewords, layout), corrected = [];
  const solve = i => solveRankedBlock(blocks[i], indexes[i], layout.parityPerBlock,
    scores, shouldContinue, rankedOutliers);
  const missing = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!shouldContinue()) return null;
    corrected[i] = solve(i);
    if (!corrected[i]) {
      if (!calibrate) return null;
      missing.push(i);
    }
  }
  if (missing.length) {
    if (missing.length === blocks.length || !shouldContinue()) return null;
    // Reapply the photographed QR mask by transferring just the parity corrections.
    const labels = new Int8Array(bits.length).fill(-1);
    for (let i = 0; i < blocks.length; i++) {
      if (!corrected[i]) continue;
      indexes[i].forEach((global, position) => {
        const changes = blocks[i][position] ^ corrected[i][position];
        for (let k = 0; k < 8; k++) {
          const index = modules[global * 8 + k];
          labels[index] = bits[index] ^ Number(Boolean(changes & (128 >> k)));
        }
      });
    }
    const calibrated = calibrate(labels);
    if (!calibrated || calibrated.length !== bits.length) return null;
    for (const i of missing) {
      if (!shouldContinue()) return null;
      indexes[i].forEach((global, position) => {
        for (let k = 0; k < 8; k++) {
          const bit = global * 8 + k, index = modules[bit];
          scores[bit] = Math.abs(calibrated[index]);
          if (bits[index] !== Number(calibrated[index] < 0)) blocks[i][position] ^= 128 >> k;
        }
      });
      corrected[i] = solve(i);
      if (!corrected[i]) return null;
    }
  }
  return dataFromBlocks(corrected, layout.sizes);
}

export function readErasedQrMatrix(bits, unknown, version, confidence = null, options = {}) {
  const shouldContinue = options.shouldContinue ?? (() => true);
  if (!shouldContinue()) return null;
  const size = 17 + 4 * version;
  if (bits.length !== size * size || unknown.length !== bits.length) return null;
  const matrix = Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => Boolean(bits[row * size + col])));
  const { codewords, ecLevelBits } = codewordsFromMatrix(matrix, version);
  if (options.bitReliability) {
    const dataCodewords = recoverRankedBits(codewords, version, ecLevelBits, bits, unknown, options, shouldContinue);
    return dataCodewords && { dataCodewords };
  }
  const erased = codewordErasureIndexes(unknown, version);
  const bitMasks = moduleBitErasureMasks(unknown, version, codewords.length);
  let data = recoverBitErasedDataCodewords(codewords, version, ecLevelBits, bitMasks, options);
  if (!data && shouldContinue()) data = recoverErasedDataCodewords(codewords, version, ecLevelBits, erased);
  if (!data && erased.size && options.allowRankedErasures !== false && shouldContinue()) {
    const risk = new Uint16Array(codewords.length);
    const quality = confidence?.length === unknown.length ? confidence : unknown;
    visitDataBits(version, (bit, index) => { if ((bit >>> 3) < risk.length) risk[bit >>> 3] += quality[index]; });
    data = recoverRankedErasedCodewords(codewords, version, ecLevelBits, risk);
  }
  return data && { dataCodewords: data, interleavedErasures: erased.size };
}

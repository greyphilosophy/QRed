import { SAMPLES, smoothGrid } from "./shadowedGrid.js";

// On a mixed 9x9 patch the upper quartile estimates exposed paper. The
// median of the local interquartile ranges estimates this print's ink depth.
function paperLevels(median, low, size, shouldContinue) {
  const count = size * size, neighborhood = new Float32Array(81);
  const paper = new Float32Array(count), gaps = new Float32Array(count);
  const clamp = n => Math.max(0, Math.min(size - 1, n));
  for (let y = 0; y < size; y++) {
    if (!shouldContinue()) return null;
    for (let x = 0; x < size; x++) {
      let n = 0;
      for (let row = y - 4; row <= y + 4; row++) for (let col = x - 4; col <= x + 4; col++)
        neighborhood[n++] = median[clamp(row) * size + clamp(col)];
      neighborhood.sort();
      paper[y * size + x] = neighborhood[62];
      gaps[y * size + x] = neighborhood[59] - neighborhood[21];
    }
  }
  const depth = gaps.sort()[Math.floor(count / 2)];
  if (depth < 2 || depth > 96) return null;
  const level = smoothGrid(paper, size, 2);
  const weights = new Float32Array(count), offsets = new Float32Array(count);
  // Fit local paper and ink levels, weighting observations near either level.
  for (let pass = 0; pass < 8; pass++) {
    if (!shouldContinue()) return null;
    for (let i = 0; i < count; i++) {
      const delta = median[i] - level[i];
      const error = delta < -depth / 2 ? delta + depth : delta;
      const stroke = Math.max(0, median[i] - low[i] - depth * 1.8);
      weights[i] = Math.exp(-.5 * (error / (.27 * depth)) ** 2 - stroke / depth);
      offsets[i] = weights[i] * error;
    }
    const sigma = pass < 4 ? 2 : 1.3;
    const weight = smoothGrid(weights, size, sigma), offset = smoothGrid(offsets, size, sigma);
    for (let i = 0; i < count; i++) level[i] += offset[i] / Math.max(.01, weight[i]);
  }
  return { level, depth };
}

// Input is an unsmoothed square luminance raster. Each feature plane and
// the signed first-pass scores contain one value per module in QR row order.
export function moduleFeatures(pixels, size, shouldContinue) {
  if (!Number.isInteger(size) || size < 21 || size > 177 ||
      pixels?.length !== (size * SAMPLES) ** 2) return null;
  const count = size * size, width = size * SAMPLES;
  const quantiles = [0, .05, .1, .2, .3, .5, .7, .8, .9, .95, 1];
  const values = quantiles.map(() => new Float32Array(count));
  const cell = new Float32Array((SAMPLES - 2) ** 2);
  for (let row = 0; row < size; row++) {
    if (!shouldContinue()) return null;
    for (let col = 0; col < size; col++) {
      let n = 0;
      for (let y = 1; y < SAMPLES - 1; y++) for (let x = 1; x < SAMPLES - 1; x++)
        cell[n++] = pixels[(row * SAMPLES + y) * width + col * SAMPLES + x];
      cell.sort();
      for (let k = 0; k < quantiles.length; k++) {
        const p = quantiles[k] * (n - 1), a = Math.floor(p);
        values[k][row * size + col] = cell[a] + (cell[Math.ceil(p)] - cell[a]) * (p - a);
      }
    }
  }
  const [min, p5, p10, p20, p30, median, p70, p80, p90, p95, max] = values;
  const levels = paperLevels(median, p10, size, shouldContinue);
  if (!levels || !shouldContinue()) return null;
  const { level, depth } = levels;
  // Bright tails measure exposed paper, while spread and nearby texture
  // characterize text strokes, graphics and the QR ink itself.
  const difference = (a, b) => a.map((value, i) => value - b[i]);
  const features = [median, p30, p70, p90, p10, p5, min, p95, max].map(v => difference(v, level));
  features.push(level, difference(p90, p10), difference(max, min), difference(p80, p20),
    difference(p95, p5), difference(p95, median), difference(median, p5),
    difference(max, median), difference(median, min));
  const covered = min.map((v, i) => Number(v < level[i] - 5 * depth));
  const ink = features[0].map((v, i) => Number(v < -.5 * depth && v > -1.75 * depth &&
    min[i] > median[i] - 3.75 * depth));
  const texture = smoothGrid(ink, size, 2);
  features.push(smoothGrid(covered, size, 1), smoothGrid(covered, size, 2),
    smoothGrid(ink, size, 1), texture, smoothGrid(ink, size, 3));
  const scores = features[0].map((v, i) => {
    const signal = v / depth + .5;
    const stroke = Math.max(0, (median[i] - p10[i]) / depth - 1.4);
    const weight = Math.exp(-Math.min(8, stroke * 1.6 + 8 * Math.max(0, Math.abs(signal) - 1)));
    return signal * weight * Math.min(1, Math.max(.001, texture[i] * 4));
  });
  return shouldContinue() ? { features, scores } : null;
}

const TREES = 32, MIN_LEAF = 8, MAX_DEPTH = 12;

// Corrected blocks supply 0 (paper) or 1 (ink). Unresolved modules have
// label -1. The ensemble's signed vote is negative for ink and near zero
// for uncertain readings, so its magnitude can rank erasures within a block.
export function calibrateModules(features, labels, shouldContinue) {
  if (!shouldContinue() || !features?.length || labels.length > 177 ** 2 ||
      features.some(f => f.length !== labels.length)) return null;
  const ids = new Uint16Array(labels.length), scores = new Float32Array(labels.length);
  let count = 0, dark = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0) {
    ids[count++] = i;
    dark += labels[i];
  }
  if (Math.min(dark, count - dark) < 32) return null;

  // Each tree samples fresh split thresholds from this frame's corrected blocks.
  let seed = 1;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  function train(start, end, black, depth) {
    const n = end - start;
    let best = 0, chosen, cut, middle, leftDark;
    if (depth < MAX_DEPTH && black && black < n && n >= 2 * MIN_LEAF) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const f = features[Math.floor(random() * features.length)];
        const a = f[ids[start + Math.floor(random() * n)]], b = f[ids[start + Math.floor(random() * n)]];
        const threshold = (a + b) / 2;
        let left = 0, ink = 0;
        for (let j = start; j < end; j++) if (f[ids[j]] < threshold) { left++; ink += labels[ids[j]]; }
        if (Math.min(left, n - left) < MIN_LEAF) continue;
        // Reduction in Gini impurity, scaled by a constant for this node.
        const gain = (ink * n - black * left) ** 2 / (left * (n - left));
        if (gain > best) {
          best = gain; chosen = f; cut = threshold; middle = start + left; leftDark = ink;
        }
      }
    }
    if (!chosen) return { score: 1 - 2 * black / n };
    let k = start;
    for (let i = start; i < end; i++) if (chosen[ids[i]] < cut) {
      const swap = ids[k]; ids[k++] = ids[i]; ids[i] = swap;
    }
    return { chosen, cut, left: train(start, middle, leftDark, depth + 1),
      right: train(middle, end, black - leftDark, depth + 1) };
  }
  for (let tree = 0; tree < TREES; tree++) {
    if (!shouldContinue()) return null;
    const root = train(0, count, dark, 0);
    for (let i = 0; i < scores.length; i++) {
      let node = root;
      while (node.chosen) node = node.chosen[i] < node.cut ? node.left : node.right;
      scores[i] += node.score / TREES;
    }
  }
  return shouldContinue() ? scores : null;
}

import { sampleGrid, SAMPLES, smoothGrid } from "./shadowedGrid.js";
import { moduleFeatures, calibrateModules } from "./adaptiveConfidence.js";
import { recoverSampledQrMatrix } from "./pageAlignedRecovery.js";

export function recoverAdaptiveGrid(image, measured, version, shouldContinue) {
  const size = 17 + 4 * version;
  const initial = sampleGrid(image, measured, size, shouldContinue, { smooth: false });
  if (!initial || !shouldContinue()) return null;
  const map = refinePaleGrid(initial, measured, size, shouldContinue);
  if (!map || !shouldContinue()) return null;
  const pixels = sampleGrid(image, map, size, shouldContinue, { smooth: false });
  if (!pixels || !shouldContinue()) return null;
  const observed = moduleFeatures(pixels, size, shouldContinue);
  if (!observed || !shouldContinue()) return null;
  const { scores, features } = observed;
  const bits = Uint8Array.from(scores, score => Number(score < 0));
  return recoverSampledQrMatrix({ size, bits, unknown: new Uint8Array(bits.length).fill(1) }, map, version, {
    bitReliability: scores.map(Math.abs), rankedOutliers: true, shouldContinue,
    calibrate: labels => calibrateModules(features, labels, shouldContinue),
  });
}

// Estimate the local phase of faint module edges, excluding steep strokes.
// Each cell shifts together to preserve its measured spread and texture.
function refinePaleGrid(pixels, map, size, shouldContinue) {
  const width = size * SAMPLES, shifts = [];
  const blur = smoothGrid(pixels, width, 1.2, 3);
  const cos = [], sin = [];
  for (let k = 0; k < SAMPLES; k++) {
    cos.push(Math.cos(2 * Math.PI * k / SAMPLES)); sin.push(Math.sin(2 * Math.PI * k / SAMPLES));
  }
  for (const horizontal of [true, false]) {
    const stride = horizontal ? 1 : width;
    const real = new Float32Array(size * size), imaginary = new Float32Array(real.length);
    for (let y = 0; y < width; y++) {
      if (!shouldContinue()) return null;
      for (let x = 0; x < width; x++) {
        if (horizontal ? !x : !y) continue;
        const i = y * width + x, edge = Math.abs(blur[i] - blur[i - stride]);
        if (edge > 4 || blur[i] < 100) continue;
        const k = (horizontal ? x : y) % SAMPLES, cell = Math.floor(y / SAMPLES) * size + Math.floor(x / SAMPLES);
        real[cell] += edge ** 2 * cos[k]; imaginary[cell] += edge ** 2 * sin[k];
      }
    }
    const r = smoothGrid(real, size, 5), im = smoothGrid(imaginary, size, 5);
    const phase = r.map((a, i) => Math.atan2(im[i], a) / (2 * Math.PI));
    // Unwrap phase along each edge, starting in the interior where the
    // alignment grid has support on both sides.
    const center = size >> 1;
    for (const step of [size, 1]) {
      for (let i = 0; i < size; i++) for (const d of [-1, 1]) {
        const start = step === size ? i : i * size;
        for (let j = center + d; j >= 0 && j < size; j += d) {
          const at = start + j * step, prev = phase[at - d * step];
          phase[at] += Math.round(prev - phase[at]);
        }
      }
    }
    shifts.push(smoothGrid(phase, size, 2));
  }
  const limit = shift => Math.max(-1, Math.min(1, shift));
  return (x, y) => {
    const col = Math.min(size - 1, Math.floor(x)), row = Math.min(size - 1, Math.floor(y));
    const i = row * size + col;
    return map(x + limit(shifts[0][i]), y + limit(shifts[1][i]));
  };
}

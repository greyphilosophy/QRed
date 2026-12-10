import { expect, it } from "vitest";
import { calibrateModules, moduleFeatures } from "./adaptiveConfidence.js";
import { SAMPLES } from "./shadowedGrid.js";

function syntheticSamples() {
  const size = 41, width = size * SAMPLES;
  const pixels = new Float32Array(width ** 2);
  const bits = Int8Array.from({ length: size ** 2 }, (_, i) => i % 2);
  const labels = bits.map((bit, i) => i % 3 ? -1 : bit);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const index = row * size + col;
    const gray = 170 + row - 8 * bits[index];
    for (let y = 0; y < SAMPLES; y++) for (let x = 0; x < SAMPLES; x++) {
      const covered = col % 5 === 2 && x >= 2 && x <= 5;
      pixels[(row * SAMPLES + y) * width + col * SAMPLES + x] = covered ? 60 : gray;
    }
  }
  return { pixels, bits, labels, size };
}

// A vertical stroke can dominate a module's median. The exposed portion
// still distinguishes paper from pale ink in other, unlabeled blocks.
it("calibrates covered cells using corrected labels from this grid alone", () => {
  const { pixels, bits, labels, size } = syntheticSamples();
  const { features, scores } = moduleFeatures(pixels, size, () => true);
  const errors = reading => bits.filter((bit, i) => labels[i] < 0 && bit !== Number(reading[i] < 0)).length;
  expect(errors(scores)).toBeGreaterThan(100);
  const calibrated = calibrateModules(features, labels, () => true);
  expect(errors(calibrated)).toBeLessThan(10);
  expect(calibrateModules(features, labels.map(() => -1), () => true)).toBeNull();
  expect(calibrateModules(features, labels.map(() => 1), () => true)).toBeNull();
  expect(calibrateModules(features, labels, () => true)).toEqual(calibrated);
});

it("discards partial results on cancellation and rejects a flat grid", () => {
  const { pixels, labels, size } = syntheticSamples();
  const { features } = moduleFeatures(pixels, size, () => true);
  let calls = 0;
  expect(moduleFeatures(pixels, size, () => ++calls < 4)).toBeNull();
  expect(calls).toBe(4);
  calls = 0;
  expect(calibrateModules(features, labels, () => ++calls < 4)).toBeNull();
  expect(calls).toBe(4);
  expect(moduleFeatures(pixels.fill(180), size, () => true)).toBeNull();
});

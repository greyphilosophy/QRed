import { expect, it, vi } from "vitest";
import QRCode from "qrcode";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrData } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { recoverSampledQrMatrix } from "./pageAlignedRecovery.js";
import { collectModuleSamples, classifyModuleSamples, classifyLocalModuleSamples,
  measureLocalModuleContrast, sharpenModuleLuminance } from "./rectifiedModuleSamples.js";

// Geometry is independent of the ink/foreground thresholds. Read it once
// per candidate grid and reuse these observations for every threshold retry.
// This buffer is local to one scan; it never changes the retained photo.
it("reads geometry once while threshold retries retain their own ink and erasure decisions", () => {
  const version = 7, size = 45, side = size * 20;
  const gray = new Uint8Array(side * side).fill(245);
  // Three first-row cells: pale ink, darker ink, and completely covered text.
  for (let y = 0; y < 20; y++) for (let x = 0; x < 60; x++)
    gray[y * side + x] = x < 20 ? 225 : x < 40 ? 170 : 25;
  const original = gray.slice();
  const moduleMap = vi.fn((col, row) => ({ x: col * 20, y: row * 20 }));
  const observations = collectModuleSamples(gray, side, side, moduleMap, version);
  expect(moduleMap).toHaveBeenCalledTimes(size * size * 25);
  const broad = classifyModuleSamples(observations, 230, 160);
  const lighter = classifyModuleSamples(observations, 220, 160);
  const textMask = classifyModuleSamples(observations, 230, 180);
  expect(Array.from(broad.bits.slice(0, 4))).toEqual([1, 1, 0, 0]);
  expect(Array.from(lighter.bits.slice(0, 4))).toEqual([0, 1, 0, 0]);
  expect(Array.from(textMask.bits.slice(0, 4))).toEqual([1, 0, 0, 0]);
  expect(Array.from(broad.unknown.slice(0, 4))).toEqual([0, 0, 1, 0]);
  expect(Array.from(textMask.unknown.slice(0, 4))).toEqual([0, 1, 1, 0]);
  expect(Array.from(textMask.confidence.slice(0, 4))).toEqual([0, 30, 30, 0]);
  expect(moduleMap).toHaveBeenCalledTimes(size * size * 25);
  expect(gray).toEqual(original);
});

it("owns each RGBA observation buffer independently of its source and other scans", () => {
  const rgba = new Uint8ClampedArray([210, 200, 175, 255, 20, 40, 80, 255]);
  const original = rgba.slice(), map = () => ({ x: 0, y: 0 });
  const first = collectModuleSamples(rgba, 2, 1, map, 1);
  const second = collectModuleSamples(rgba, 2, 1, map, 1);
  const luminance = (77 * 210 + 150 * 200 + 29 * 175 + 128) >> 8;
  expect(first.values).toHaveLength(21 * 21 * 25);
  expect(first.values.every(value => value === luminance)).toBe(true);
  expect(first.values.buffer).not.toBe(rgba.buffer);
  expect(first.values.buffer).not.toBe(second.values.buffer);
  first.values[0] = 0;
  expect(second.values[0]).toBe(luminance);
  expect(rgba).toEqual(original);
  rgba.fill(0);
  expect(second.values.every(value => value === luminance)).toBe(true);
});

// Vote only exposed pixels. Dark text and ambiguous votes remain erasures;
// QR parity must resolve them before the normal signature check can succeed.
it("keeps covered, tied and out-of-frame observations as uncertain evidence", () => {
  const values = new Uint8Array(4 * 25).fill(245);
  values.fill(200, 0, 12); // 12 dark / 13 light: ambiguous.
  values.fill(200, 25, 40); // 15 dark / 10 light: sufficient margin.
  values[50] = 25; // One foreground stroke still marks an erasure.
  values.fill(0, 75); // Outside the photo is missing, not recovered ink.
  const sampled = classifyModuleSamples({ values, size: 2 }, 230, 160);
  expect(Array.from(sampled.bits)).toEqual([0, 1, 0, 0]);
  expect(Array.from(sampled.unknown)).toEqual([1, 0, 1, 1]);
  expect(Array.from(sampled.confidence)).toEqual([4, 0, 1, 30]);
  const outside = collectModuleSamples(new Uint8Array([245]), 1, 1, () => ({ x: -1, y: 2 }), 7);
  expect(outside.values.every(value => value === 0)).toBe(true);
});

// A shadowed print can have pale ink near 220 in one corner and near 170 in
// another, even after paper normalization. Calibrate both ink and foreground
// locally instead of calling all pixels below a fixed level opaque text.
// Only observed pixels enter this estimate, never expected document bytes.
it("measures local ink and paper across a shadow instead of erasing darker watermark ink", () => {
  const size = 45, values = new Uint8Array(size * size * 25);
  const expected = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const i = row * size + col;
    expected[i] = Number((col + row) % 2 === 0);
    const paper = 252 - 42 * row / (size - 1), ink = 222 - 62 * row / (size - 1);
    values.fill(Math.round(expected[i] ? ink : paper), i * 25, (i + 1) * 25);
  }
  const original = values.slice();
  const local = classifyLocalModuleSamples({ values, size });
  expect(local.bits).toEqual(expected);
  expect(local.unknown.some(Boolean)).toBe(false);
  const fixed = classifyModuleSamples({ values, size }, 230, 180);
  expect(fixed.bits).not.toEqual(expected);
  expect(fixed.unknown.some(Boolean)).toBe(true);
  expect(values).toEqual(original);
});

// Uniform/fully covered neighborhoods have no usable contrast.
it("keeps dark foreground and absent contrast uncertain during local calibration", () => {
  const size = 25, values = new Uint8Array(size * size * 25);
  for (let i = 0; i < size * size; i++) values.fill(i % 2 ? 245 : 200, i * 25, (i + 1) * 25);
  values.fill(25, 12 * size * 25, (12 * size + 4) * 25);
  const local = classifyLocalModuleSamples({ values, size });
  expect(Array.from(local.unknown.slice(12 * size, 12 * size + 4))).toEqual([1, 1, 1, 1]);
  values.fill(245);
  expect(classifyLocalModuleSamples({ values, size }).unknown.every(Boolean)).toBe(true);
  values.fill(0);
  expect(classifyLocalModuleSamples({ values, size }).unknown.every(Boolean)).toBe(true);
});

it("stops local calibration when its cooperative deadline expires", () => {
  const size = 45, values = new Uint8Array(size * size * 25).fill(245);
  const original = values.slice();
  let checks = 0;
  expect(classifyLocalModuleSamples({ values, size }, {
    shouldContinue: () => ++checks < size + 3,
  })).toBeNull();
  expect(checks).toBe(size + 3);
  expect(values).toEqual(original);
});

it.each([8, 12])("matches sorted local estimates with the sliding histogram at radius %i", radius => {
  const size = 29, values = new Uint8Array(size * size * 25);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const at = (row * size + col) * 25;
    values.fill(100 + (row * 17 + col * 31 + row * col * 7) % 155, at, at + 25);
  }
  const measured = measureLocalModuleContrast({ size, values }, { radius });
  // Independent, deliberately slow reference includes every clipped edge
  // and every horizontal window transition, not only one central patch.
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const nearby = [];
    for (let y = Math.max(0, row - radius); y <= Math.min(size - 1, row + radius); y++)
      for (let x = Math.max(0, col - radius); x <= Math.min(size - 1, col + radius); x++)
        nearby.push(values[(y * size + x) * 25]);
    nearby.sort((a, b) => a - b);
    const paper = nearby[Math.floor(nearby.length * 0.85)];
    const exposed = nearby.filter(value => value > paper * 0.65);
    let ink = exposed[Math.floor(exposed.length * 0.2)], light = exposed[Math.floor(exposed.length * 0.8)];
    for (let iteration = 0; iteration < 5; iteration++) {
      const middle = (ink + light) / 2;
      const dark = exposed.filter(value => value < middle), white = exposed.filter(value => value >= middle);
      if (dark.length) ink = dark.reduce((sum, value) => sum + value, 0) / dark.length;
      if (white.length) light = white.reduce((sum, value) => sum + value, 0) / white.length;
    }
    expect(measured.inkLevels[row * size + col]).toBe(ink);
    expect(measured.paperLevels[row * size + col]).toBe(light);
  }
});

// Reuse the measured local levels for a bounded nearby-threshold retry.
// Resampling can move antialiased strokes across the midpoint without
// changing the observed ink and paper clusters or the measured QR geometry.
it("reuses one calibration for nearby threshold retries without remeasuring pixels", () => {
  const size = 29, values = new Uint8Array(size * size * 25), index = 14 * size + 14;
  for (let i = 0; i < size * size; i++) values.fill(i % 2 ? 250 : 200, i * 25, (i + 1) * 25);
  values.fill(223, index * 25, (index + 1) * 25);
  const samples = { size, values }, shouldContinue = vi.fn(() => true);
  const contrast = measureLocalModuleContrast(samples, { radius: 12, shouldContinue });
  expect(shouldContinue).toHaveBeenCalledTimes(size * 2);
  shouldContinue.mockClear();
  const middle = classifyLocalModuleSamples(samples, { contrast, shouldContinue });
  const darker = classifyLocalModuleSamples(samples, { contrast, thresholdFraction: 0.4, shouldContinue });
  expect(middle.bits[index]).toBe(1);
  expect(darker.bits[index]).toBe(0);
  expect(shouldContinue).toHaveBeenCalledTimes(size * 2);
});

it("recovers exact signed bytes under varying contrast and still rejects an unrelated key", async () => {
  const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Synthetic local contrast recovery. ".repeat(35), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z", pageContext: { pageNumber: 1, pageCount: 2, documentRoot: "a1".repeat(32) },
  });
  expect(seals).toHaveLength(1);
  const { payloadBytes } = createQRedQrData(seals[0]);
  const symbol = QRCode.create([{ data: payloadBytes, mode: "byte" }], {
    version: 31, errorCorrectionLevel: "L",
  });
  const size = symbol.modules.size, values = new Uint8Array(size * size * 25);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const paper = 252 - 42 * row / (size - 1), ink = 222 - 62 * row / (size - 1);
    const base = symbol.modules.get(row, col) ? ink : paper;
    const covered = row > 10 && row < size - 10 && row % 19 === 0 && col % 4 !== 0;
    for (let sample = 0; sample < 25; sample++) {
      values[(row * size + col) * 25 + sample] = covered && sample < 12
        ? 30 : Math.round(base + (sample % 5) - 2);
    }
  }
  const original = values.slice(), map = (col, row) => ({ x: col, y: row });
  const recover = sampled => recoverSampledQrMatrix(sampled, map, 31,
    { allowSingleBitError: true, allowRankedErasures: false });
  expect(recover(classifyModuleSamples({ values, size }, 230, 180))?.seal).not.toBe(seals[0]);
  const recovered = recover(classifyLocalModuleSamples({ values, size }));
  expect(recovered?.seal).toBe(seals[0]);
  expect(values).toEqual(original);
  await expect(verifyQRedSeals([recovered.seal], publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true, page_number: 1, page_count: 2,
  });
  await expect(verifyQRedSeals([recovered.seal], "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI"))
    .resolves.toMatchObject({ status: "INVALID" });
}, 10000);

// One bounded edge-emphasis retry for camera/resize interpolation. Work only
// from measured luminance: no expected QR bits or source document are used.
// The retained photo and the ordinary native observations remain unchanged.
it("emphasizes measured edges without changing uniform light, linear ramps, or the input", () => {
  const flat = new Uint8Array(25).fill(210);
  expect(sharpenModuleLuminance(flat, 5, 5)).toEqual(flat);
  const ramp = Uint8Array.from({ length: 25 }, (_, i) => 80 + (i % 5) * 15 + Math.floor(i / 5) * 10);
  expect(sharpenModuleLuminance(ramp, 5, 5)).toEqual(ramp);
  const dark = new Uint8Array(9).fill(220); dark[4] = 20;
  const light = new Uint8Array(9).fill(20); light[4] = 230;
  const darkOriginal = dark.slice(), lightOriginal = light.slice();
  const sharpenedDark = sharpenModuleLuminance(dark, 3, 3);
  const sharpenedLight = sharpenModuleLuminance(light, 3, 3);
  expect(sharpenedDark[4]).toBe(0);
  expect(sharpenedLight[4]).toBe(255);
  expect(sharpenedDark[0]).toBe(220);
  expect(sharpenedLight[8]).toBe(20);
  expect(dark).toEqual(darkOriginal);
  expect(light).toEqual(lightOriginal);
});

it("abandons edge emphasis when its cooperative deadline expires", () => {
  // A partial first row must not leak a change to the original on cancellation.
  const gray = new Uint8Array(25).fill(220);
  gray[6] = 20;
  const original = gray.slice();
  let calls = 0;
  expect(sharpenModuleLuminance(gray, 5, 5, { shouldContinue: () => ++calls < 3 })).toBeNull();
  expect(calls).toBe(3);
  expect(gray).toEqual(original);
});

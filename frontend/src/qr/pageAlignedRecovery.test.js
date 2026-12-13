import { expect, it, vi } from "vitest";
import jsQR from "jsqr";
import * as erasure from "./qrErasureRecovery.js";
import * as alignment from "./qrAlignmentRefinement.js";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { recoverRefinedQrRegion, recoverSampledQrMatrix, sampleRefinedQrMatrix } from "./pageAlignedRecovery.js";
import { bytePayloadFromCodewords, qredPayloadFromScanResult } from "./qrPayload.js";

vi.mock("jsqr", { spy: true });

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";

// Version 27 has 22 markers. After eight misses even a perfect fit of
// every remaining marker falls below the page reader's 66% requirement.
it("ends both page alignment searches as soon as the required quality is unreachable", () => {
  const width = 1000, height = 1000;
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(245) };
  const mapping = vi.fn((u, v) => ({ x: u * width, y: v * height }));
  const region = { x: 0, y: 0, width: 1, height: 1 };
  expect(recoverRefinedQrRegion(image, mapping, region, 27)).toBeNull();
  // Each pass maps the center and two neighbors, then three points per marker.
  expect(mapping).toHaveBeenCalledTimes(2 * (3 + 8 * 3));
});

// Either version field can establish the grid with up to three bad bits.
// Reject a mismatch in both before spending time on ordinary decoding or
// erasure recovery. Parity can still recover a payload on a rejected grid.
it.each([
  [0, 0, false, "ordinary"],
  [3, 4, false, "ordinary"],
  [4, 3, false, "ordinary"],
  [4, 4, false, "reject"],
  [3, 4, true, "erasure"],
  [4, 4, true, "reject"],
])("checks version damage %i/%i before decoding (covered finders: %s, expected %s)", async (top, bottom, covered, route) => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Fictional optical control. ".repeat(30),
    encodingStrategy: "plaintext", timestamp: "2026-10-31T12:00:00Z",
  });
  const { modules, version } = createQRedQrSymbol(seals[0]);
  expect(version).toBeGreaterThanOrEqual(7);
  const { size } = modules;
  const bits = Uint8Array.from(modules.data), unknown = new Uint8Array(bits.length);
  for (const [index, i] of [0, 5, 12, 17].entries()) {
    const row = Math.floor(i / 3), col = size - 11 + i % 3;
    if (index < top) bits[row * size + col] ^= 1;
    if (index < bottom) bits[col * size + row] ^= 1;
  }
  // Mark a damaged data module so an ordinary miss is eligible for parity.
  bits[bits.length - 1] ^= 1;
  unknown[bits.length - 1] = 1;
  if (covered) {
    for (const [y, x] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
      for (let row = y; row < y + 7; row++) bits.fill(0, row * size + x, row * size + x + 7);
    }
  }

  jsQR.mockClear();
  const parity = vi.spyOn(erasure, "readErasedQrMatrix");
  try {
    const sampled = { bits, size, unknown, confidence: unknown.slice() };
    const result = recoverSampledQrMatrix(sampled, (x, y) => ({ x, y }), version);
    expect(jsQR).toHaveBeenCalledTimes(route === "reject" ? 0 : 1);
    expect(parity).toHaveBeenCalledTimes(route === "erasure" ? 1 : 0);
    if (route === "reject") {
      expect(result).toBeNull();
      return;
    }
    if (route === "erasure") {
      expect(jsQR).toHaveBeenCalledBefore(parity);
      expect(result?.code.erasureAware).toBe(true);
    }
    expect(result?.seal).toBe(seals[0]);
    await expect(verifyQRedSeals([result.seal], publicKey)).resolves.toMatchObject({ signature_valid: true });
  } finally {
    parity.mockRestore();
    jsQR.mockClear();
  }
});

// Isolate optical sampling after public-pattern alignment. The renderer
// knows the signed modules; the sampler receives only pixels and a grid.
function printedText(symbol, { strokes = true } = {}) {
  const cellWidth = 12, cellHeight = 16, margin = 48;
  const width = symbol.modules.size * cellWidth + 2 * margin;
  const height = symbol.modules.size * cellHeight + 2 * margin;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const col = Math.floor((x - margin) / cellWidth), row = Math.floor((y - margin) / cellHeight);
    const inGrid = col >= 0 && row >= 0 && col < symbol.modules.size && row < symbol.modules.size;
    const paper = 240 - 28 * y / height;
    let value = paper * (inGrid && symbol.modules.get(row, col) ? 0.85 : 1);
    if (strokes && x > 90 && x < width - 90 && y > 120 && y < height - 120 &&
        y % 80 < 9 && Math.floor(x / 35) % 4 !== 0) value = 25;
    const offset = (y * width + x) * 4;
    data[offset] = data[offset + 1] = data[offset + 2] = value;
    data[offset + 3] = 255;
  }
  return { image: { data, width, height },
    moduleMap: (col, row) => ({ x: margin + col * cellWidth, y: margin + row * cellHeight }) };
}

it("recovers the exact signed payload through letter strokes that corrupt mean sampling", async () => {
  const { seals } = await createQRedSeals({
    privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
    content: "Text foreground robust sampling and public QR alignment evidence. ".repeat(20),
    encodingStrategy: "plaintext", timestamp: "2026-10-31T12:00:00Z",
  });
  expect(seals).toHaveLength(1);
  const symbol = createQRedQrSymbol(seals[0]);
  const { image, moduleMap } = printedText(symbol);
  const recover = foregroundRobust => {
    const sampled = sampleRefinedQrMatrix(image, moduleMap, symbol.version, { foregroundRobust });
    const recovered = erasure.readErasedQrMatrix(sampled.bits, sampled.unknown, symbol.version, sampled.confidence);
    return recovered && qredPayloadFromScanResult({ data: "", version: symbol.version,
      binaryData: bytePayloadFromCodewords(recovered.dataCodewords, symbol.version) });
  };
  expect(recover(false)).not.toBe(seals[0]);
  const recovered = recover(true);
  expect(recovered).toBe(seals[0]);
  await expect(verifyQRedSeals([recovered], publicKey)).resolves.toMatchObject({ status: "VALID" });

  // The real alignment/retry path must also recover it, not only sampling
  // against the renderer's exact module centers.
  const mapping = (u, v) => moduleMap(u * symbol.modules.size, v * symbol.modules.size);
  const region = { x: 0, y: 0, width: 1, height: 1 };
  // Keep narrow-center sampling first for clean prints. Broad sampling must
  // never replace a working low-noise result or run more than once on a miss.
  const refine = vi.spyOn(alignment, "refineQrModuleGrid");
  function scan(input, expectedPasses) {
    refine.mockClear();
    const result = recoverRefinedQrRegion(input, mapping, region, symbol.version);
    expect(refine.mock.calls.map(call => call[4].foregroundRobust)).toEqual(expectedPasses);
    return result;
  }
  try {
    const clean = printedText(symbol, { strokes: false });
    expect(scan(clean.image, [false])?.seal).toBe(seals[0]);
    expect(scan(image, [false, true])?.seal).toBe(seals[0]);

    // With every pixel obscured there is no QR evidence to reconstruct.
    image.data.fill(25);
    expect(recover(true)).toBeFalsy();
    expect(scan(image, [false, true])).toBeNull();
  } finally {
    refine.mockRestore();
  }
}, 30000);

// On the foreground retry, read 25 interior pixels per module. Average the
// brightest fifth only where a dark stroke is present; elsewhere retain the
// full mean so a stray bright edge pixel cannot erase pale QR ink. Dark
// letter strokes must not drag down either the module decision or its local
// mid-tone estimate. The within-cell range also records foreground evidence
// for parity recovery, even when a few exposed pixels remain readable.
it("preserves pale module evidence and flags strokes without contaminating the local threshold", () => {
  const version = 7, size = 17 + 4 * version, cell = 20;
  const width = size * cell, height = width;
  const data = new Uint8ClampedArray(width * height * 4);
  const setPixel = (x, y, value) => data.set([value, value, value, 255], (y * width + x) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    setPixel(x, y, (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? 230 : 210);
  }
  const image = { data, width, height };
  const moduleMap = (col, row) => ({ x: col * cell, y: row * cell });
  const samples = [4, 7, 10, 13, 16];
  const stroke = (row, col) => {
    for (const y of samples.slice(0, 4)) for (const x of samples) {
      setPixel(col * cell + x, row * cell + y, 25);
    }
  };
  // A pale dark module with a few bright samples, but no opaque stroke.
  for (const x of samples.slice(0, 4)) setPixel(20 * cell + x, 20 * cell + 4, 245);
  stroke(20, 23); stroke(20, 26);
  // Surround an untouched dark module with foreground strokes; the local
  // threshold must not be dragged below that module's original ink level.
  for (let row = 29; row <= 35; row++) for (let col = 29; col <= 35; col++) {
    if (row !== 32 || col !== 32) stroke(row, col);
  }
  const narrow = sampleRefinedQrMatrix(image, moduleMap, version);
  const robust = sampleRefinedQrMatrix(image, moduleMap, version, { foregroundRobust: true });
  const at = (sampled, row, col) => {
    const i = row * size + col;
    return [sampled.bits[i], sampled.unknown[i], sampled.confidence[i]];
  };
  expect(at(narrow, 20, 23)[0]).toBe(1);
  expect(at(robust, 20, 20)).toEqual([1, 0, 0]);
  expect(at(robust, 20, 23)).toEqual([0, 1, 9]);
  expect(at(robust, 20, 26)).toEqual([1, 1, 9]);
  expect(at(robust, 32, 32)).toEqual([1, 0, 0]);
  expect(at(robust, 32, 33)).toEqual([0, 1, 9]);
  expect(at(robust, 20, 27)).toEqual([0, 0, 0]);
});

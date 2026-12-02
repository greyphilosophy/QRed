import { encodeChunk, qrPayloadBytes, sealString, utf8 } from "../sealFormat.js";
import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { filterWatermark } from "./watermarkFilter.js";
import { recoverModuleAwareCandidate, scanModuleAwareQr } from "./moduleAwareScan.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { qredPayloadFromScanResult } from "./qrPayload.js";
import { scanWatermarkPreview } from "./scanQrImage.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";

function photographedQr({ text = true, blank = false, symbol, inkColor = null } = {}) {
  const qr = symbol ?? QRCode.create("QRED.ORG", { version: 10, errorCorrectionLevel: "L" });
  const tile = 10, margin = 4;
  const width = (qr.modules.size + margin * 2) * tile;
  const height = width;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const row = Math.floor(y / tile) - margin, col = Math.floor(x / tile) - margin;
    const moduleInk = !blank && row >= 0 && col >= 0 &&
      row < qr.modules.size && col < qr.modules.size && qr.modules.get(row, col);
    const paper = 248 - y / height * 35;
    const offset = (y * width + x) * 4;
    // Black text is placed through the module centers, but leaves exposed
    // areas of the pale underlying modules. Keep finder patterns untouched.
    const inFinder = row < 9 && col < 9 ||
      row < 9 && col >= qr.modules.size - 9 ||
      row >= qr.modules.size - 9 && col < 9;
    const crossing = inkColor ? x % tile >= 3 && x % tile <= 6 : x % tile === 4 || x % tile === 5;
    const textInk = text && !inFinder && row >= 0 && col >= 0 &&
      crossing && y > 70 && y < height - 70;
    const value = Math.round((moduleInk ? paper * 0.85 : paper) + ((x + y * 3) % 5 - 2));
    const color = textInk ? inkColor ?? [20, 20, 20] : [value, value, value];
    rgba[offset] = color[0]; rgba[offset + 1] = color[1]; rgba[offset + 2] = color[2];
    rgba[offset + 3] = 255;
  }
  return { rgba, width, height };
}

describe("module-aware watermark recovery", () => {
  it("authenticates a pale watermark photographed under a warm paper tint", async () => {
    const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
    const { seals } = await createQRedSeals({
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey,
      content: "Printed invoice 1042", timestamp: "2026-11-04T12:00:00Z",
    });
    const { rgba, width, height } = photographedQr({ symbol: createQRedQrSymbol(seals[0]), text: false });
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] *= .84; rgba[i + 1] *= .77; rgba[i + 2] *= .69;
    }
    const code = scanWatermarkPreview(rgba, width, height);
    const seal = qredPayloadFromScanResult(code);
    expect(seal).toBe(seals[0]);
    await expect(verifyQRedSeals([seal], publicKey)).resolves.toMatchObject({ signature_valid: true });
  });
  it("locates the QR grid and reads exposed portions of text-obscured modules", () => {
    const { rgba, width, height } = photographedQr();
    const filtered = filterWatermark(rgba, width, height, 3);
    const code = scanModuleAwareQr(rgba, filtered, width, height);
    expect(code?.data).toBe("QRED.ORG");
    expect(code?.moduleAware).toBe(true);
    expect(code?.location?.topLeftFinderPattern).toBeDefined();
  });

  it("preserves the complete binary seal message", () => {
    const payload = sealString(encodeChunk(new Uint8Array(32).fill(23), 0, 2, utf8.encode("signed-page-evidence-".repeat(30))));
    const symbol = createQRedQrSymbol(payload);
    const { rgba, width, height } = photographedQr({ symbol });
    const filtered = filterWatermark(rgba, width, height, 3);
    const code = scanModuleAwareQr(rgba, filtered, width, height);
    expect(code?.binaryData).toEqual(Array.from(qrPayloadBytes(payload)));
    expect(qredPayloadFromScanResult(code)).toBe(payload);
  });

  it.each([
    ["bright yellow", [255, 245, 100]],
    ["light cyan", [100, 235, 240]],
  ])("recovers the complete byte message through %s foreground crossing most module centers", (_name, inkColor) => {
    const payload = sealString(encodeChunk(new Uint8Array(32).fill(23), 0, 2, utf8.encode("colored-ink-evidence-".repeat(30))));
    const symbol = createQRedQrSymbol(payload);
    const { rgba, width, height } = photographedQr({ symbol, inkColor });
    const filtered = filterWatermark(rgba, width, height, 3);
    const code = scanModuleAwareQr(rgba, filtered, width, height);
    expect(code?.binaryData).toEqual(Array.from(qrPayloadBytes(payload)));
    expect(qredPayloadFromScanResult(code)).toBe(payload);
  });

  it("does not fabricate a QR from shadowed blank paper", () => {
    const { rgba, width, height } = photographedQr({ text: false, blank: true });
    const filtered = filterWatermark(rgba, width, height, 3);
    expect(scanModuleAwareQr(rgba, filtered, width, height)).toBeNull();
  });

  it("rejects malformed input without scanning", () => {
    expect(scanModuleAwareQr(new Uint8ClampedArray(4), new Uint8ClampedArray(4), 100, 100)).toBeNull();
  });
});

describe("module-aware erasure fallback", () => {
  it("recovers a QRed byte payload with explicitly hidden modules", () => {
    const payload = sealString(encodeChunk(new Uint8Array(32).fill(23), 0, 2,
      utf8.encode("erasure-evidence-".repeat(30))));
    const symbol = createQRedQrSymbol(payload);
    const size = symbol.modules.size;
    const bits = Uint8Array.from({ length: size * size }, (_, i) =>
      Number(symbol.modules.get(Math.floor(i / size), i % size)));
    const unknown = new Uint8Array(bits.length);
    for (let y = 18; y < 20; y++) for (let x = 10; x < size - 10; x++) {
      if (symbol.modules.isReserved(y, x)) continue;
      const i = y * size + x;
      unknown[i] = 1; bits[i] = 0;
    }
    const candidate = { bits, unknown, version: symbol.version };
    const result = recoverModuleAwareCandidate(candidate);
    expect(result?.erasureRecovered).toBe(true);
    expect(qredPayloadFromScanResult(result)).toBe(payload);
    expect(recoverModuleAwareCandidate(candidate, () => false)).toBeNull();
    // Expiry inside the real solver must stop its later parity blocks, not
    // wait until an entire candidate has finished before checking again.
    let checks = 0;
    expect(recoverModuleAwareCandidate(candidate, () => ++checks <= 3)).toBeNull();
    expect(checks).toBeGreaterThan(3);
  });

  it("does not return generic QR payloads from the erasure fallback", () => {
    const symbol = QRCode.create([{ data: "not a seal", mode: "byte" }]);
    const size = symbol.modules.size;
    const bits = Uint8Array.from({ length: size * size }, (_, i) =>
      Number(symbol.modules.get(Math.floor(i / size), i % size)));
    expect(recoverModuleAwareCandidate({ bits, unknown: new Uint8Array(bits.length),
      version: symbol.version })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import ECLevel from "qrcode/lib/core/error-correction-level.js";
import Utils from "qrcode/lib/core/utils.js";
import ECCode from "qrcode/lib/core/error-correction-code.js";
import { createQRedQrData, qredPayloadCapacity } from "../qredQr.js";
import { decodeTransport, encodeChunk, qrPayloadBytes, sealString } from "../sealFormat.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { encodePageEvidence } from "../pageEvidence.js";
import { bytePayloadFromCodewords, extractQrBytePayload, qredPayloadFromScanResult } from "./qrPayload.js";

describe("standard QR byte payloads", () => {
  const seal = sealString(encodeChunk(new Uint8Array(32).fill(23), 0, 2,
    Uint8Array.from([0, 255, 128, 192, 254, 10])));

  it("uses the decoder's ordinary message bytes even when they are not UTF-8", () => {
    const binaryData = Array.from(qrPayloadBytes(seal));
    expect(qredPayloadFromScanResult({ data: "", binaryData })).toBe(seal);
    expect(qredPayloadFromScanResult({ data: seal })).toBe(seal);
    expect(qredPayloadFromScanResult({ data: "QRED.ORG" })).toBeNull();
    expect(qredPayloadFromScanResult({ data: "QRED4:invalid" })).toBeNull();
  });

  // Reject damaged compressed candidates before they can stop optical recovery.
  // Framing alone is insufficient: an over-corrected QR can retain its header
  // but contain invalid DEFLATE data or a wrong checksum. This bounded check
  // never authenticates content; normal native decoding/signatures still run.
  // Without forced finalization, ended is true only after the actual stream
  // terminator and checksum. Otherwise a truncated stream could look finished.
  it.each(["zlib", "gzip"])("keeps searching after a damaged %s stream in a recovered candidate", async encodingStrategy => {
    const { seals } = await createQRedSeals({
      content: "Synthetic compressed photo regression. ".repeat(8), encodingStrategy,
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q",
      timestamp: "2026-11-03T00:00:00Z",
    });
    const bytes = qrPayloadBytes(seals[0]), parsed = decodeTransport(bytes);
    expect(parsed.multipart).toBeFalsy();
    expect(qredPayloadFromScanResult({ binaryData: bytes })).toBe(seals[0]);
    const bodyOffset = bytes.length - parsed.data.length;
    for (const [position, value] of encodingStrategy === "zlib" ? [[0, 0], [1, bytes[bodyOffset + 1] ^ 1]] : [[0, 0], [2, 7], [3, 224]]) {
      const corrupt = bytes.slice(); corrupt[bodyOffset + position] = value;
      expect(qredPayloadFromScanResult({ binaryData: corrupt })).toBeNull();
      expect(qredPayloadFromScanResult({ data: sealString(corrupt) })).toBeNull();
    }
    const bodyDamage = bytes.slice(); bodyDamage[bodyOffset + Math.floor(parsed.data.length / 2)] ^= 128;
    const checksumDamage = bytes.slice(); checksumDamage[checksumDamage.length - 1] ^= 1;
    for (const corrupt of [bodyDamage, checksumDamage, bytes.slice(0, -1), Uint8Array.from([...bytes, 0])]) {
      expect(qredPayloadFromScanResult({ binaryData: corrupt })).toBeNull();
      expect(qredPayloadFromScanResult({ data: sealString(corrupt) })).toBeNull();
    }
  });

  // Read the single ordinary byte segment emitted by QRed after Reed-Solomon
  // recovery. Never search padding, skip a terminator, or infer a hidden length.
  it("reads only the declared message and ignores bytes beyond its terminator", () => {
    const qr = createQRedQrData("Hi");
    const altered = qr.bytes.slice();
    altered.set([0xde, 0xad, 0xbe, 0xef], 4);
    expect(extractQrBytePayload(altered, qr.version)).toBe("Hi");
    expect(bytePayloadFromCodewords(Uint8Array.from([0, 0x40, 0x10, 0x41]), 1)).toBeNull();
    // The retired alphanumeric marker + terminator + private length format.
    const legacy = Uint8Array.from([0x20, 0x3d, 0x44, 0x44, 0xad, 0x4f, 0x50, 0x40,
      0, qrPayloadBytes(seal).length, ...qrPayloadBytes(seal)]);
    expect(extractQrBytePayload(legacy, 1)).toBeNull();
    expect(qredPayloadFromScanResult({ data: "QRED.ORG", correctedData: legacy })).toBeNull();
    expect(qredPayloadFromScanResult({ data: "QRED.ORG", binaryData: legacy })).toBeNull();
  });

  // A readable header does not establish a readable body. Parse by the
  // declared format, since visual evidence can contain non-UTF-8 bytes.
  // Structural acceptance cannot authenticate even a well-formed edit.
  it("leaves a readable single-digit alteration for signature verification", async () => {
    const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
    const { seals } = await createQRedSeals({ content: "Fictional record 7", encodingStrategy: "plaintext",
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey });
    const bytes = qrPayloadBytes(seals[0]);
    expect(bytes.at(-1)).toBe("7".charCodeAt(0));
    bytes[bytes.length - 1] = "2".charCodeAt(0);
    const altered = sealString(bytes);
    expect(qredPayloadFromScanResult({ binaryData: bytes })).toBe(altered);
    expect(qredPayloadFromScanResult({ data: altered })).toBe(altered);
    await expect(verifyQRedSeals(seals, publicKey)).resolves.toMatchObject({ status: "VALID" });
    await expect(verifyQRedSeals([altered], publicKey)).resolves.toMatchObject({ status: "INVALID" });
  });

  it("rejects malformed plaintext UTF-8 before accepting an optical candidate", async () => {
    const { seals } = await createQRedSeals({ content: "Fictional letter", encodingStrategy: "plaintext",
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" });
    const bytes = qrPayloadBytes(seals[0]);
    expect(qredPayloadFromScanResult({ binaryData: bytes })).toBe(seals[0]);
    bytes[bytes.length - 1] = 255;
    expect(qredPayloadFromScanResult({ binaryData: bytes })).toBeNull();
    expect(qredPayloadFromScanResult({ data: sealString(bytes) })).toBeNull();
  });

  it("parses plaintext page evidence by its declared format and rejects damaged lengths", async () => {
    const pageEvidence = encodePageEvidence({ text: "Fictional letter", width: 612, height: 792,
      visual: { codebook: 1, columns: 2, rows: 2, indices: new Uint8Array([255, 128, 254, 192]) } });
    const { seals } = await createQRedSeals({ content: "Fictional letter", pageEvidence,
      pageContext: { pageNumber: 1, pageCount: 1 }, encodingStrategy: "plaintext",
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" });
    const bytes = qrPayloadBytes(seals[0]), body = bytes.length - decodeTransport(bytes).data.length;
    // The visual bytes deliberately cannot be decoded as standalone UTF-8.
    expect(qredPayloadFromScanResult({ binaryData: bytes })).toBe(seals[0]);
    for (const corrupt of [bytes.slice(0, -1), Uint8Array.from([...bytes, 0])])
      expect(qredPayloadFromScanResult({ binaryData: corrupt })).toBeNull();
    bytes[body + 6] = 127;
    expect(qredPayloadFromScanResult({ data: sealString(bytes) })).toBeNull();
  });

  it("rejects truncated headers and lengths instead of reading beyond corrected data", () => {
    for (const version of [1, 9, 10, 40]) {
      expect(bytePayloadFromCodewords(Uint8Array.from([0x40]), version)).toBeNull();
      expect(bytePayloadFromCodewords(Uint8Array.from([0x4f, 0xff, 0xff]), version)).toBeNull();
    }
    for (const version of [0, 41, 1.5, undefined]) {
      expect(bytePayloadFromCodewords(new Uint8Array(4), version)).toBeNull();
    }
  });

  it("fits a byte header and whole payload at every QR capacity boundary", () => {
    for (let version = 1; version <= 40; version++) for (const level of [ECLevel.L, ECLevel.M, ECLevel.Q, ECLevel.H]) {
      const capacity = qredPayloadCapacity(version, level);
      const available = (Utils.getSymbolTotalCodewords(version) - ECCode.getTotalCodewordsCount(version, level)) * 8;
      const header = version < 10 ? 12 : 20;
      expect(header + capacity * 8).toBeLessThanOrEqual(available);
      expect(header + (capacity + 1) * 8).toBeGreaterThan(available);
    }
    expect(["L", "M", "Q", "H"].map(level => qredPayloadCapacity(40, ECLevel[level])))
      .toEqual([2953, 2331, 1663, 1273]);
  });
});

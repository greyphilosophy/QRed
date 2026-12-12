import { describe, expect, it } from "vitest";
import { concatenate, sha256, utf8 } from "./sealFormat.js";
import {
  decodeFinalPdfReceipt, decodeFinalPdfReceiptHeader, encodeFinalPdfReceipt,
  finalPdfReceiptHeader, finalPdfReceiptMessage, finalPdfRecordRoot,
  FINAL_PDF_RECEIPT_BYTES, FINAL_PDF_RECEIPT_LINE_BYTES, MAX_FINAL_PDF_BASE_BYTES,
  MAX_FINAL_PDF_BYTES,
} from "./finalPdfReceiptFormat.js";

const parameters = { mode: 3, keyId: "0123456789abcdef", pdfLength: 512, originalPages: 2,
  finalPages: 3, recordRoot: new Uint8Array(32).fill(19) };

describe("final PDF receipt wire format", () => {
  it("encodes local and account context with fixed byte lengths and unambiguous fields", () => {
    for (const mode of [3, 4]) {
      const expected = { ...parameters, mode }, header = finalPdfReceiptHeader(expected);
      expect(header).toHaveLength(57);
      expect(decodeFinalPdfReceiptHeader(header)).toEqual(expected);
      const signature = new Uint8Array(64).fill(23);
      const encoded = encodeFinalPdfReceipt(header, signature);
      expect(encoded).toHaveLength(FINAL_PDF_RECEIPT_BYTES);
      expect(decodeFinalPdfReceipt(encoded)).toEqual({ ...expected, header, signature });
    }
    expect(FINAL_PDF_RECEIPT_LINE_BYTES).toBeLessThan(255);
    expect(MAX_FINAL_PDF_BASE_BYTES + FINAL_PDF_RECEIPT_LINE_BYTES).toBe(MAX_FINAL_PDF_BYTES);
  });

  it("binds the ML-DSA-65 receipt and page signatures to separate v2 domains within the PDF limit", async () => {
    const a = new Uint8Array(3309).fill(5), b = new Uint8Array(3309).fill(6);
    const count = new Uint8Array([0, 0, 0, 2]), digest = new Uint8Array(32).fill(7);
    const recordRoot = await finalPdfRecordRoot([a, b], 6);
    expect(recordRoot).toEqual(await sha256(concatenate([
      utf8.encode("QRed final PDF ordered page records v2\0"), count, a, b,
    ])));
    await expect(finalPdfRecordRoot([a, b.slice(0, 64)], 6)).rejects.toThrow("page signature");
    const fields = { ...parameters, mode: 6, recordRoot, pdfLength: MAX_FINAL_PDF_BYTES - 4906 };
    const header = finalPdfReceiptHeader(fields);
    expect(finalPdfReceiptMessage(header, digest)).toEqual(concatenate([
      utf8.encode("QRed final PDF receipt v2\0"), header, digest,
    ]));
    const encoded = encodeFinalPdfReceipt(header, a);
    expect(encoded).toHaveLength(3366);
    expect(decodeFinalPdfReceipt(encoded)).toEqual({ ...fields, header, signature: a });
    expect(() => finalPdfReceiptHeader({ ...fields, pdfLength: fields.pdfLength + 1 })).toThrow("length");
    expect(() => encodeFinalPdfReceipt(header, a.slice(0, 64))).toThrow("signature");
    expect(() => decodeFinalPdfReceipt(encoded.slice(0, 121))).toThrow();
    encoded[0] = 3;
    expect(() => decodeFinalPdfReceipt(encoded)).toThrow();
  });

  it("binds an explicit record count and ordered fixed-width page signatures", async () => {
    const a = new Uint8Array(64).fill(1), b = new Uint8Array(64).fill(2), count = new Uint8Array([0, 0, 0, 2]);
    expect(await finalPdfRecordRoot([a, b])).toEqual(await sha256(concatenate([
      utf8.encode("QRed final PDF ordered page records v1\0"), count, a, b,
    ])));
    expect(await finalPdfRecordRoot([a, b])).not.toEqual(await finalPdfRecordRoot([b, a]));
    expect(await finalPdfRecordRoot([a])).not.toEqual(await finalPdfRecordRoot([a, b]));
    await expect(finalPdfRecordRoot([a, a])).rejects.toThrow("Duplicate");
    await expect(finalPdfRecordRoot([])).rejects.toThrow();
    await expect(finalPdfRecordRoot([a.subarray(1)])).rejects.toThrow();
  });

  it("signs the complete header and computed digest under a new domain", () => {
    const header = finalPdfReceiptHeader(parameters), digest = new Uint8Array(32).fill(31);
    expect(finalPdfReceiptMessage(header, digest)).toEqual(concatenate([
      utf8.encode("QRed final PDF receipt v1\0"), header, digest,
    ]));
    expect(finalPdfReceiptMessage(header, digest)).not.toEqual(finalPdfReceiptMessage(finalPdfReceiptHeader({ ...parameters, mode: 4 }), digest));
    expect(() => finalPdfReceiptMessage(header, digest.subarray(1))).toThrow();
  });

  it.each([
    { mode: 2 }, { mode: "3" }, { keyId: "0" }, { pdfLength: 0 }, { pdfLength: -1 },
    { pdfLength: MAX_FINAL_PDF_BASE_BYTES + 1 }, { pdfLength: NaN }, { pdfLength: 512.5 },
    { originalPages: 0 }, { originalPages: 65536 }, { finalPages: 1 }, { finalPages: Infinity },
    { recordRoot: new Uint8Array(31) },
  ])("rejects malformed shared parameters %j", update => {
    expect(() => finalPdfReceiptHeader({ ...parameters, ...update })).toThrow();
  });

  it("rejects malformed wire length, mode, integer overflow and signature length", () => {
    const header = finalPdfReceiptHeader(parameters);
    expect(() => decodeFinalPdfReceipt(new Uint8Array(FINAL_PDF_RECEIPT_BYTES - 1))).toThrow();
    expect(() => encodeFinalPdfReceipt(header, new Uint8Array(63))).toThrow();
    const badMode = header.slice(); badMode[0] = 255;
    expect(() => decodeFinalPdfReceiptHeader(badMode)).toThrow();
    const overflow = header.slice(); overflow.fill(255, 9, 17);
    expect(() => decodeFinalPdfReceiptHeader(overflow)).toThrow();
  });
});

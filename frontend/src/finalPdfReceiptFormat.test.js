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

  it.each([
    { mode: 6, revision: 2, signatureBytes: 3309, receiptBytes: 3366, addedBytes: 4906 },
    { mode: 8, revision: 4, signatureBytes: 2479, receiptBytes: 2536, addedBytes: 3705 },
    { mode: 9, revision: 5, signatureBytes: 1251, receiptBytes: 1308, addedBytes: 1915 },
    { mode: 7, revision: 3, signatureBytes: 2420, receiptBytes: 2477, addedBytes: 3626 },
  ])("binds mode $mode receipt and page signatures to separate v$revision domains within the PDF limit", async ({
    mode, revision, signatureBytes, receiptBytes, addedBytes,
  }) => {
    const a = new Uint8Array(signatureBytes).fill(5), b = new Uint8Array(signatureBytes).fill(6);
    const count = new Uint8Array([0, 0, 0, 2]), digest = new Uint8Array(32).fill(7);
    const recordRoot = await finalPdfRecordRoot([a, b], mode);
    expect(recordRoot).toEqual(await sha256(concatenate([
      utf8.encode(`QRed final PDF ordered page records v${revision}\0`), count, a, b,
    ])));
    await expect(finalPdfRecordRoot([a, b.slice(0, 64)], mode)).rejects.toThrow("page signature");
    const fields = { ...parameters, mode, recordRoot, pdfLength: MAX_FINAL_PDF_BYTES - addedBytes };
    const header = finalPdfReceiptHeader(fields);
    expect(finalPdfReceiptMessage(header, digest)).toEqual(concatenate([
      utf8.encode(`QRed final PDF receipt v${revision}\0`), header, digest,
    ]));
    const encoded = encodeFinalPdfReceipt(header, a);
    expect(encoded).toHaveLength(receiptBytes);
    expect(decodeFinalPdfReceipt(encoded)).toEqual({ ...fields, header, signature: a });
    expect(() => finalPdfReceiptHeader({ ...fields, pdfLength: fields.pdfLength + 1 })).toThrow("length");
    expect(() => encodeFinalPdfReceipt(header, a.slice(0, 64))).toThrow("signature");
    expect(() => decodeFinalPdfReceipt(encoded.slice(0, 121))).toThrow();
    for (const wrongMode of [3, mode === 6 ? 7 : 6]) {
      encoded[0] = wrongMode;
      expect(() => decodeFinalPdfReceipt(encoded)).toThrow();
    }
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

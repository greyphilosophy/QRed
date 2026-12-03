// Public, invented documents only. This is an isolated format experiment, not
// an application acceptance test and not a deployed verification shortcut.
import { beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { getPublicKeyAsync, signAsync } from "@noble/ed25519";
import { createQRedSeals } from "../../src/qredSealer.js";
import { verifySealCollection } from "../../src/sealCollection.js";
import { renderSealedPdf } from "../../src/pdf/renderSealedPdf.js";
import { renderPdfPage, withPdfDocument } from "../../src/pdf/readPdfText.js";
import { ADDED_BYTES, RECEIPT_PREFIX, attachExactPdfReceipt, verifyExactPdfReceipt } from "./receipt.js";

const directory = resolve("test-artifacts/exact-pdf-receipt");
const keys = {
  // Published fictional-fixture seed. Never use this key for actual documents.
  privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q",
};
const timestamp = "2026-11-02T22:28:38.060Z";
const texts = ["Cedar Archive\nReference 2037\nStatus Complete\nAmount 120.00",
  "Cedar Archive - recipient copy\nReview date 2037-06-14\nApproved amount 120.00"];
const sha = value => createHash("sha256").update(value).digest("hex");
const bytes = value => new Uint8Array(value);
const concat = (...parts) => bytes(Buffer.concat(parts.map(part => Buffer.from(part))));
const ascii = value => bytes(Buffer.from(value, "ascii"));
const tailAt = pdf => Buffer.from(pdf).lastIndexOf(ascii("startxref\n"));
const receiptLine = pdf => pdf.slice(tailAt(pdf) - ADDED_BYTES, tailAt(pdf));
const copyReceipt = (base, line) => concat(base.slice(0, tailAt(base)), line, base.slice(tailAt(base)));
const replaceReceipt = (file, line) => concat(file.slice(0, tailAt(file) - ADDED_BYTES), line, file.slice(tailAt(file)));
const fileBytes = async file => bytes(await file.arrayBuffer());
let base, delivered, pages, pageSeals, manifest;

async function buildFixture({ otherKey = keys, objectStreams = true, markerTokens = false } = {}) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date(timestamp)); pdf.setModificationDate(new Date(timestamp));
  if (markerTokens) pdf.setTitle("Decoy startxref\n42\n%%EOF\n" + RECEIPT_PREFIX + "AAAA");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, text] of texts.entries()) {
    const page = pdf.addPage([612, 792]);
    page.drawText(text, { x: 54, y: 720, size: 22, lineHeight: 34, font });
    page.drawRectangle({ x: 54, y: 500, width: 70 + index * 20, height: 35,
      color: rgb(0.3, 0.1, 0.5) });
    if (markerTokens) {
      // These are inert comments inside a real, uncompressed content stream.
      const content = pdf.context.register(pdf.context.stream(ascii(
        "% Decoy terminal grammar in a content stream\n% " + RECEIPT_PREFIX + "AAAA\n% startxref\n% 42\n% %%EOF\n")));
      page.node.addContentStream(content);
    }
  }
  const source = await pdf.save({ useObjectStreams: objectStreams });
  // Mirror pdfClientSeal.js's two-leaf documentMerkleRoot exactly: SHA-256 of
  // each UTF-8 text body, followed by SHA-256 of the two hexadecimal leaves.
  // This fixture intentionally uses text bodies, not source-OCR page evidence.
  const documentRoot = sha(sha(Buffer.from(texts[0])) + sha(Buffer.from(texts[1])));
  const records = await Promise.all(texts.map((content, index) => createQRedSeals({ content, ...otherKey, timestamp,
    pageContext: { pageNumber: index + 1, pageCount: texts.length, documentRoot } })));
  const sealed = await renderSealedPdf({ file: new Blob([source], { type: "application/pdf" }),
    pageSealResults: records, pagesWithText: [true, true], pageScalingStrategy: "seal-sheets" });
  let pdfBytes = await fileBytes(sealed.blob);
  if (!objectStreams) {
    const reloaded = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    pdfBytes = await reloaded.save({ useObjectStreams: false, updateFieldAppearances: false });
  }
  const seals = records.flatMap(record => record.seals);
  // These are real independently verified records, not flags supplied by the
  // experimental receipt or by PDF metadata.
  const verifiedPages = await verifySealCollection(seals, otherKey.publicKey);
  expect(verifiedPages).toHaveLength(2);
  expect(verifiedPages.every(page => page.status === "VALID" && page.signature_valid)).toBe(true);
  return { pdfBytes, verifiedPages, seals };
}

async function verify(file = delivered, overrides = {}) {
  return verifyExactPdfReceipt(file, { publicKey: keys.publicKey, verifiedPages: pages, ...overrides });
}

async function expectRejected(file, overrides = {}) {
  const result = await verify(file, overrides);
  expect(result.status).not.toBe("matched");
  expect(result.verifiedFile).toBeUndefined();
  if (result.fallbackFile) expect(await fileBytes(result.fallbackFile)).toEqual(file);
  return result;
}

function mutateReceipt(file, change) {
  const line = Buffer.from(receiptLine(file)).toString("ascii");
  const raw = bytes(Buffer.from(line.slice(RECEIPT_PREFIX.length).trimEnd(), "base64url"));
  change(raw);
  return replaceReceipt(file, ascii(RECEIPT_PREFIX + Buffer.from(raw).toString("base64url") + "\n"));
}

beforeAll(async () => {
  mkdirSync(directory, { recursive: true });
  const fixture = await buildFixture();
  base = fixture.pdfBytes; pages = fixture.verifiedPages; pageSeals = fixture.seals;
  const signingStart = performance.now();
  delivered = await attachExactPdfReceipt(base, { ...keys, verifiedPages: pages });
  const signingMs = performance.now() - signingStart;
  const verificationStart = performance.now();
  const result = await verify();
  const verificationMs = performance.now() - verificationStart;
  expect(result.status).toBe("matched");
  writeFileSync(join(directory, "base.pdf"), base);
  writeFileSync(join(directory, "with-receipt.pdf"), delivered);
  writeFileSync(join(directory, "authenticated.pdf"), await fileBytes(result.verifiedFile));
  manifest = { experimental: true, privateKeySupported: true, accountSigningImplemented: false,
    baseBytes: base.length, deliveredBytes: delivered.length, addedBytes: delivered.length - base.length,
    signingMs, verificationMs, originalPages: result.originalPages, finalPages: result.finalPages,
    baseSha256: sha(base), authenticatedSha256: result.sha256 };
  writeFileSync(join(directory, "summary.json"), JSON.stringify(manifest, null, 2) + "\n");
}, 30_000);

describe("experimental exact final-PDF receipt", () => {
  it("authenticates every finished PDF byte, retaining the exact immutable render input", async () => {
    const result = await verify();
    expect(result.status).toBe("matched");
    expect(await fileBytes(result.verifiedFile)).toEqual(base);
    expect(result.originalPages).toBe(2); expect(result.finalPages).toBe(3);
    expect(delivered.length - base.length).toBe(ADDED_BYTES);
    expect(receiptLine(delivered).length).toBeLessThan(255);
    expect(result.fallbackFile).toBeUndefined();
    expect(pageSeals.length).toBeGreaterThan(0);
  });

  it("also supports the writer's xref-table output without reserializing it", async () => {
    const fixture = await buildFixture({ objectStreams: false });
    expect(Buffer.from(fixture.pdfBytes).includes(ascii("\nxref\n"))).toBe(true);
    const withReceipt = await attachExactPdfReceipt(fixture.pdfBytes, { ...keys, verifiedPages: fixture.verifiedPages });
    const result = await verify(withReceipt, { verifiedPages: fixture.verifiedPages });
    expect(result.status).toBe("matched");
    expect(await fileBytes(result.verifiedFile)).toEqual(fixture.pdfBytes);
  }, 30_000);

  it("requires trust and independent page authentication instead of accepting receipt key claims", async () => {
    expect((await verify(delivered, { publicKey: "" })).status).toBe("untrusted");
    const seed = new Uint8Array(32).fill(43);
    const differentKey = Buffer.from(await getPublicKeyAsync(seed)).toString("base64url");
    expect((await verify(delivered, { publicKey: differentKey })).status).toBe("untrusted");
    await expectRejected(delivered, { publicKey: keys.publicKey + "=" });
    await expectRejected(delivered, { publicKey: keys.publicKey.slice(1) });
    // Same decoded 32 bytes, but non-zero unused Base64URL padding bits.
    await expectRejected(delivered, { publicKey: keys.publicKey.slice(0, -1) + "R" });
    await expectRejected(delivered, { verifiedPages: pages.map(page => ({ ...page, status: "UNVERIFIED", signature_valid: false })) });
    await expectRejected(delivered, { verifiedPages: undefined });
  });

  it("rejects reordered, missing, duplicate, mixed-key and different-document records", async () => {
    for (const wrong of [[...pages].reverse(), [pages[0]], [pages[0], pages[0]],
      pages.map((page, index) => index ? { ...page, key_id: "0000000000000000" } : page),
      pages.map((page, index) => index ? { ...page, document_root: "f".repeat(64) } : page)]) await expectRejected(delivered, { verifiedPages: wrong });
    const other = await createQRedSeals({ content: "A different authentic record", ...keys, timestamp,
      pageContext: { pageNumber: 1, pageCount: 1 } });
    const otherPages = await verifySealCollection(other.seals, keys.publicKey);
    await expectRejected(delivered, { verifiedPages: otherPages });
    const later = await Promise.all(texts.map((content, index) => createQRedSeals({ content, ...keys,
      timestamp: "2026-11-03T22:28:38.060Z", pageContext: { pageNumber: index + 1, pageCount: 2,
        documentRoot: pages[0].document_root } })));
    const laterPages = await verifySealCollection(later.flatMap(record => record.seals), keys.publicKey);
    expect(laterPages.every(page => page.status === "VALID")).toBe(true);
    expect(laterPages.map(page => page.document_root)).toEqual(pages.map(page => page.document_root));
    // Valid records for the same content/key/count still refer to a different
    // signing iteration, and cannot substitute for the bound signature IDs.
    await expectRejected(delivered, { verifiedPages: laterPages });
  });

  it("keeps missing and failed proofs distinct while preserving the untouched fallback bytes", async () => {
    expect((await verify(base)).status).toBe("absent");
    expect(await fileBytes((await verify(base)).fallbackFile)).toEqual(base);
    const changed = bytes(delivered); changed[20] ^= 1;
    expect((await expectRejected(changed)).status).toBe("invalid");
  });

  it("rejects a same-length byte change anywhere outside the receipt", async () => {
    const positions = [7, 20, Math.floor(base.length / 3), Math.floor(base.length * 2 / 3), tailAt(delivered) + 10];
    for (const position of positions) {
      const changed = bytes(delivered); changed[position] ^= 1;
      expect(changed.length).toBe(delivered.length);
      await expectRejected(changed);
    }
  });

  it("rejects a receipt copied to another same-length PDF", async () => {
    const changedBase = bytes(base); changedBase[7] = changedBase[7] === 55 ? 54 : 55;
    const copied = copyReceipt(changedBase, receiptLine(delivered));
    expect(copied.length).toBe(delivered.length);
    await expectRejected(copied);
  });

  it.each([
    ["LF", new Uint8Array([10])], ["CR", new Uint8Array([13])],
    ["NUL", new Uint8Array([0])], ["space", new Uint8Array([32])],
  ])("rejects even one appended %s byte", async (_name, suffix) => {
    await expectRejected(concat(delivered, suffix));
  });

  it.each(["\n", "\r", "\r\n"])("does not issue a receipt for a non-profile trailing line ending %j", async ending => {
    await expect(attachExactPdfReceipt(concat(base, ascii(ending)), { ...keys, verifiedPages: pages }))
      .rejects.toThrow("Unsupported terminal PDF trailer");
  });

  it("rejects an appended second PDF and never chooses an older receipt", async () => {
    await expectRejected(concat(delivered, ascii("\n"), base));
  });

  it("rejects a duplicate or relocated receipt", async () => {
    expect((await expectRejected(copyReceipt(delivered, receiptLine(delivered)))).status).toBe("invalid");
    await expectRejected(concat(base.slice(0, 9), receiptLine(delivered), base.slice(9)));
    const displaced = concat(delivered.slice(0, tailAt(delivered)), ascii("% extra unsigned comment\n"), delivered.slice(tailAt(delivered)));
    expect((await expectRejected(displaced)).status).toBe("invalid");
    const oversized = replaceReceipt(delivered, ascii(RECEIPT_PREFIX + "A".repeat(300) + "\n"));
    expect((await expectRejected(oversized)).status).toBe("invalid");
    const separated = concat(delivered.slice(0, tailAt(delivered)), ascii("\n"), delivered.slice(tailAt(delivered)));
    expect((await expectRejected(separated)).status).toBe("invalid");
  });

  it("does not confuse marker/trailer text in genuine strings or content streams with a terminal receipt", async () => {
    const fixture = await buildFixture({ markerTokens: true, objectStreams: false });
    expect((await verify(fixture.pdfBytes, { verifiedPages: fixture.verifiedPages })).status).toBe("absent");
    const signed = await attachExactPdfReceipt(fixture.pdfBytes, { ...keys, verifiedPages: fixture.verifiedPages });
    const result = await verify(signed, { verifiedPages: fixture.verifiedPages });
    expect(result.status).toBe("matched");
    expect(await fileBytes(result.verifiedFile)).toEqual(fixture.pdfBytes);
  }, 30_000);

  it("rejects malformed, noncanonical, short and overlong receipt encodings", async () => {
    const line = Buffer.from(receiptLine(delivered)).toString("ascii");
    for (const changedLine of [line.replace("RECEIPT-1", "RECEIPT-2"), line.replace("\n", "\r\n"),
      line.slice(0, -1) + "=\n", line.slice(0, -2) + "\n", line.slice(0, -1) + "AAAA\n",
      line.replace("FILE-RECEIPT-1 ", "FILE-RECEIPT-1  ")]) {
      await expectRejected(replaceReceipt(delivered, ascii(changedLine)));
    }
  });

  it("authenticates every header field and strictly verifies the complete signature", async () => {
    for (const offset of [0, 7, 8, 15, 16, 19, 20, 23, 24, 55, 56, 87, 88, 119]) {
      await expectRejected(mutateReceipt(delivered, receipt => { receipt[offset] ^= 1; }));
    }
    for (const [offset, length] of [[8, 8], [16, 4], [20, 4]]) {
      await expectRejected(mutateReceipt(delivered, receipt => receipt.fill(0, offset, offset + length)));
      await expectRejected(mutateReceipt(delivered, receipt => receipt.fill(255, offset, offset + length)));
    }
  });

  it("uses domain separation and checks parsed page count even for a newly signed malformed claim", async () => {
    const line = Buffer.from(receiptLine(delivered)).toString("ascii");
    const receipt = bytes(Buffer.from(line.slice(RECEIPT_PREFIX.length).trimEnd(), "base64url"));
    const seed = bytes(Buffer.from(keys.privateKey, "base64url"));
    const baseDigest = bytes(createHash("sha256").update(base).digest());
    const wrongDomainSignature = await signAsync(concat(ascii("A different signature purpose\0"), receipt.slice(0, 56), baseDigest), seed);
    receipt.set(wrongDomainSignature, 56);
    await expectRejected(replaceReceipt(delivered, ascii(RECEIPT_PREFIX + Buffer.from(receipt).toString("base64url") + "\n")));
    const original = bytes(Buffer.from(line.slice(RECEIPT_PREFIX.length).trimEnd(), "base64url"));
    new DataView(original.buffer).setUint32(20, 4);
    original.set(await signAsync(concat(ascii("QRed experimental final PDF receipt v1\0"), original.slice(0, 56), baseDigest), seed), 56);
    const result = await expectRejected(replaceReceipt(delivered, ascii(RECEIPT_PREFIX + Buffer.from(original).toString("base64url") + "\n")));
    expect(result.reason).toContain("Parsed PDF page count");
  });

  it("copies input before awaiting and hands the renderer an immutable authenticated snapshot", async () => {
    const mutable = bytes(delivered);
    const verification = verify(mutable);
    mutable.fill(0);
    const result = await verification;
    expect(result.status).toBe("matched");
    const exposedCopy = await fileBytes(result.verifiedFile); exposedCopy.fill(0);
    expect(await fileBytes(result.verifiedFile)).toEqual(base);
  });

  it("honors cancellation without returning a stale exact result", async () => {
    const controller = new AbortController();
    const pending = verify(delivered, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects visible text edits, page reordering and added pages with the original receipt", async () => {
    const altered = await PDFDocument.load(base, { updateMetadata: false });
    const first = altered.getPage(0), font = await altered.embedFont(StandardFonts.HelveticaBold);
    first.drawRectangle({ x: 50, y: 674, width: 300, height: 30, color: rgb(1, 1, 1) });
    first.drawText("Reference 2032", { x: 54, y: 686, size: 22, font });
    const changed = await altered.save({ updateFieldAppearances: false });
    writeFileSync(join(directory, "changed-text.pdf"), copyReceipt(changed, receiptLine(delivered)));
    await expectRejected(copyReceipt(changed, receiptLine(delivered)));
    const reordered = await PDFDocument.create();
    for (const page of await reordered.copyPages(await PDFDocument.load(base), [1, 0, 2])) reordered.addPage(page);
    await expectRejected(copyReceipt(await reordered.save(), receiptLine(delivered)));
    const extended = await PDFDocument.load(base, { updateMetadata: false }); extended.addPage([612, 792]);
    await expectRejected(copyReceipt(await extended.save(), receiptLine(delivered)));
  });

  it("rejects a valid incremental PDF update that visibly adds words, including receipt relocation", async () => {
    const overlay = await PDFDocument.create();
    const page = overlay.addPage([612, 792]);
    page.drawText("INCREMENTAL ALTERATION", { x: 54, y: 450, size: 22 });
    writeFileSync(join(directory, "incremental-overlay.pdf"), await overlay.save());
    execFileSync("python", ["-c", [
      "from pypdf import PdfReader, PdfWriter",
      "from pathlib import Path",
      "import sys",
      "p = Path(sys.argv[1])",
      "w = PdfWriter(p / 'with-receipt.pdf', incremental=True)",
      "w.pages[0].merge_page(PdfReader(p / 'incremental-overlay.pdf').pages[0])",
      "w.write(p / 'incremental-update.pdf')",
    ].join("\n"), directory]);
    const changed = bytes(readFileSync(join(directory, "incremental-update.pdf")));
    expect(changed.slice(0, delivered.length)).toEqual(delivered);
    await withPdfDocument(new Blob([changed]), async pdf => {
      const content = await (await pdf.getPage(1)).getTextContent();
      expect(content.items.map(item => item.str).join(" ")).toContain("INCREMENTAL ALTERATION");
    });
    await expectRejected(changed);
    await expectRejected(copyReceipt(changed, receiptLine(delivered)));
    // pypdf emits a final LF. Also test the actual incremental revision with
    // the exact supported terminal grammar, so failure is not merely that LF.
    expect(changed.at(-1)).toBe(10);
    const canonicalRevision = changed.slice(0, -1);
    expect(Buffer.from(canonicalRevision).toString("latin1").endsWith("\n%%EOF")).toBe(true);
    expect((await expectRejected(canonicalRevision)).status).toBe("absent");
    const copied = await expectRejected(copyReceipt(canonicalRevision, receiptLine(delivered)));
    expect(copied.status).toBe("invalid");
  }, 30_000);

  it("leaves all PDF.js and independent Poppler rendered pages byte-identical", async () => {
    async function pdfJsRasters(file) {
      return withPdfDocument(new Blob([file]), async pdf => {
        const output = [];
        for (let number = 1; number <= pdf.numPages; number++) {
          const image = await renderPdfPage(pdf, number, 1, { reference: true });
          output.push({ width: image.width, height: image.height, sha256: sha(image.data) });
        }
        return output;
      });
    }
    const before = await pdfJsRasters(base), after = await pdfJsRasters(delivered);
    const authenticated = await pdfJsRasters(await fileBytes((await verify()).verifiedFile));
    expect(after).toEqual(before); expect(authenticated).toEqual(before);
    const poppler = {};
    for (const stem of ["base", "with-receipt", "authenticated"]) {
      execFileSync("pdftoppm", ["-r", "72", "-png", join(directory, stem + ".pdf"), join(directory, stem)]);
      poppler[stem] = Array.from({ length: 3 }, (_, index) => sha(readFileSync(join(directory, `${stem}-${index + 1}.png`))));
    }
    expect(poppler["with-receipt"]).toEqual(poppler.base);
    expect(poppler.authenticated).toEqual(poppler.base);
    manifest.pdfJs = { allPagesIdentical: true, pages: before };
    manifest.poppler = { allPagesIdentical: true, pages: poppler.base };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(manifest, null, 2) + "\n");
  }, 30_000);
});

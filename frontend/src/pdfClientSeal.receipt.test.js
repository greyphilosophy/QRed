import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { signAsync } from "@noble/ed25519";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import * as hintCodec from "./signatureHintCodec.js";
import { deriveSigningPublicKey } from "./signingKeys.js";
import { prepareAccountPdfSeal, sealPdfInBrowser } from "./pdfClientSeal.js";
import { attestationMessage, decodeFixedBase64, pageCommitment } from "./attestation.js";
import { computeKeyId } from "./sealSignature.js";
import { decodeBase64Url, encodeBase64Url, qrPayloadBytes } from "./sealFormat.js";
import { verifyQRedSeals } from "./qredVerifier.js";
import { verifySealCollection } from "./sealCollection.js";
import { finalPdfReceiptHeader, finalPdfReceiptMessage, finalPdfRecordRoot } from "./finalPdfReceiptFormat.js";
import { inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "./pdf/finalPdfReceipt.js";

// Pass through the real key expansion, signing and verification. Retain references
// to the scratch buffers long enough to inspect them after each attempt.
vi.mock("@noble/post-quantum/ml-dsa.js", async importOriginal => {
  const original = await importOriginal();
  const scheme = original.ml_dsa44;
  return { ...original, ml_dsa44: { ...scheme, keygen: vi.fn(scheme.keygen), sign: vi.fn(scheme.sign) } };
});

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";

async function sourceFile() {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText("Cedar Archive reference 2037", { x: 54, y: 700, size: 18 });
  pdf.addPage([612, 792]).drawText("Approved amount 120.00", { x: 54, y: 700, size: 18 });
  return new File([await pdf.save()], "fictional-archive.pdf", { type: "application/pdf" });
}

// Placement can change the watermark transport or append complete backup
// sheets. Authenticating before placement finishes would leave the final
// bytes unmatched; require an authenticated receipt for the delivered file.
describe("sealing final PDF receipt", () => {
  it("expands a fallback key once per PDF and clears it on success, cancellation and failure", async ({ onTestFinished }) => {
    const supports = vi.spyOn(SubtleCrypto, "supports").mockReturnValue(false);
    onTestFinished(() => supports.mockRestore());
    const key = "QRed-ML-DSA-44-private:" + privateKey;
    const expected = await deriveSigningPublicKey(key);
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    pdf.addPage([612, 792]);
    const file = new File([await pdf.save()], "blank-pages.pdf", { type: "application/pdf" });
    const options = { file, privateKey: key, publicKey: expected, pageScalingStrategy: "seal-sheets", preparationCache: {} };
    const checkAttempt = async (attempt, signatures) => {
      ml_dsa44.keygen.mockClear();
      ml_dsa44.sign.mockClear();
      await attempt();
      expect(ml_dsa44.keygen).toHaveBeenCalledOnce();
      expect(ml_dsa44.sign).toHaveBeenCalledTimes(signatures);
      expect(ml_dsa44.keygen.mock.calls[0][0].every(byte => byte === 0)).toBe(true);
      expect(ml_dsa44.keygen.mock.results[0].value.secretKey.every(byte => byte === 0)).toBe(true);
    };
    await checkAttempt(async () => {
      const result = await sealPdfInBrowser(options);
      const verifiedPages = await verifySealCollection(result.pageSealStrings.flat(), expected);
      expect(verifiedPages.map(page => page.status)).toEqual(["VALID", "VALID"]);
      const receipt = inspectFinalPdfReceipt(new Uint8Array(await result.blob.arrayBuffer()));
      expect(await verifyFinalPdfReceipt(receipt, { publicKey: expected, verifiedPages })).toMatchObject({ status: "matched" });
    }, 3);
    const cancel = new AbortController();
    await checkAttempt(() => expect(sealPdfInBrowser({ ...options, signal: cancel.signal,
      onProgress: ({ stage }) => { if (stage === "saving") cancel.abort(); },
    })).rejects.toMatchObject({ name: "AbortError" }), 2);
    const other = await deriveSigningPublicKey("QRed-ML-DSA-44-private:" + publicKey);
    await checkAttempt(() => expect(sealPdfInBrowser({ ...options, publicKey: other })).rejects.toThrow(/does not match/), 0);
  }, 30_000);

  // Packed hints leave 509 bytes per page here. The thumbnail fits that
  // budget but exceeds the 476 bytes available with the original signature.
  it("replans optional evidence and binds the new root if full signatures would add a QR", async () => {
    const pdf = await PDFDocument.create();
    const texts = ["Ref 2037", "Ref 2038"];
    for (const text of texts) pdf.addPage([612, 792]).drawText(text, { x: 54, y: 700, size: 18 });
    const file = new File([await pdf.save()], "references.pdf", { type: "application/pdf" });
    const key = "QRed-ML-DSA-44-private:" + privateKey;
    const expected = await deriveSigningPublicKey(key);
    const options = { file, privateKey: key, pageScalingStrategy: "legal-footer", encodingStrategy: "plaintext", preparationCache: {} };
    const packed = await sealPdfInBrowser(options);
    expect(packed.pageSealResults.map(page => page.total_seals)).toEqual([1, 1]);
    expect(packed.sealResult.payload_bytes).toBeGreaterThan(2953 - 33);
    const pack = vi.spyOn(hintCodec, "packSignatureHints").mockReturnValue(null);
    try {
      const raw = await sealPdfInBrowser(options);
      expect(raw.pageSealResults.map(page => page.total_seals)).toEqual([1, 1]);
      expect(raw.sealResult.document_root).not.toBe(packed.sealResult.document_root);
      for (const [seal] of raw.pageSealStrings) expect(qrPayloadBytes(seal)[4] & 0x40).toBe(0);
      const verifiedPages = await verifySealCollection(raw.pageSealStrings.flat(), expected);
      expect(verifiedPages.map(page => [page.status, page.content])).toEqual(texts.map(text => ["VALID", text]));
      const receipt = inspectFinalPdfReceipt(new Uint8Array(await raw.blob.arrayBuffer()));
      expect(await verifyFinalPdfReceipt(receipt, { publicKey: expected, verifiedPages })).toMatchObject({ status: "matched" });
    } finally {
      pack.mockRestore();
    }
  }, 30_000);

  it("derives the local public key and signs the actual final output after backup sheets are appended", async () => {
    const result = await sealPdfInBrowser({ file: await sourceFile(), privateKey: privateKey + "=", pageScalingStrategy: "seal-sheets" });
    expect(result.sheetCount).toBe(1);
    const pages = await verifySealCollection(result.pageSealStrings.flat(), publicKey);
    const inspected = inspectFinalPdfReceipt(new Uint8Array(await result.blob.arrayBuffer()));
    expect(inspected).toMatchObject({ status: "candidate", mode: 3, originalPages: 2, finalPages: 3 });
    const proof = await verifyFinalPdfReceipt(inspected, { publicKey, verifiedPages: pages });
    expect(proof.status).toBe("matched");
    expect((await PDFDocument.load(await proof.verifiedFile.arrayBuffer())).getPageCount()).toBe(3);
  }, 30_000);

  it("replans evidence for a new public key identifier and authenticates the signed PDF and backup bundle", async () => {
    const options = { file: await sourceFile(), preparationCache: {}, privateKey, pageScalingStrategy: "seal-sheets" };
    const first = await sealPdfInBrowser(options);
    expect(first.sealResult).not.toHaveProperty("issuer_did");
    const issuerDid = "did:web:issuer.example#one";
    const onProgress = vi.fn();
    const result = await sealPdfInBrowser({ ...options, issuerDid, onProgress });
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ stage: "recognizing", pageNumber: 1 }));
    const verifiedPages = await verifySealCollection(result.sheetSeals, publicKey);
    expect(verifiedPages.map(page => [page.status, page.issuer_did])).toEqual([["VALID", issuerDid], ["VALID", issuerDid]]);
    const receipt = inspectFinalPdfReceipt(new Uint8Array(await result.blob.arrayBuffer()));
    expect(await verifyFinalPdfReceipt(receipt, { publicKey, verifiedPages })).toMatchObject({ status: "matched" });
    const mixed = [verifiedPages[0], { ...verifiedPages[1], issuer_did: "did:web:other.example" }];
    expect(await verifyFinalPdfReceipt(receipt, { publicKey, verifiedPages: mixed })).toMatchObject({
      status: "invalid", reason: expect.stringMatching(/one authenticated ordered document/),
    });
  }, 30_000);

  it.each([false, true])("completes prepared account output with the same session after rendering the final sheet count (custom page %s)", async custom => {
    const pageLayouts = custom ? { 2: { mode: "legal-footer" } } : {};
    const prepared = await prepareAccountPdfSeal({ file: await sourceFile(), pageScalingStrategy: "seal-sheets", pageLayouts });
    if (custom) pageLayouts[2].mode = "seal-sheets";
    const keyId = await computeKeyId(publicKey), issued = [];
    const metadata = { key_id: keyId, timestamp: "2026-11-02T22:28:38.060Z", identity: {
      provider: "google", name_source: "google", email: "issuer@example.test", name: "Example Signer", subject: "public-receipt-fixture" } };
    const attestations = await Promise.all(prepared.pages.map(async (page, index) => {
      const signature = await signAsync(attestationMessage(metadata, await pageCommitment(page.metadata, page.content)), decodeBase64Url(privateKey));
      issued[index] = signature;
      return { ...metadata, signature: encodeBase64Url(signature), public_key: publicKey };
    }));
    const signFinalPdf = vi.fn(async request => {
      expect(request).toMatchObject({ originalPages: 2, finalPages: 3 });
      expect(Object.keys(request).sort()).toEqual(["finalPages", "originalPages", "pdfDigest", "pdfLength"]);
      const header = finalPdfReceiptHeader({ mode: 4, keyId, pdfLength: request.pdfLength,
        originalPages: issued.length, finalPages: request.finalPages, recordRoot: await finalPdfRecordRoot(issued) });
      const signature = await signAsync(finalPdfReceiptMessage(header, decodeFixedBase64(request.pdfDigest, 32)), decodeBase64Url(privateKey));
      return { ...metadata, signature: encodeBase64Url(signature) };
    });
    const result = await prepared.finish(attestations, { signFinalPdf });
    expect(result.footerPages).toEqual(custom ? [2] : []);
    expect(signFinalPdf).toHaveBeenCalledOnce();
    const authorities = { [keyId]: publicKey };
    const pages = await verifySealCollection(result.pageSealStrings.flat(), "", (seals, key) => verifyQRedSeals(seals, key, authorities));
    const proof = await verifyFinalPdfReceipt(inspectFinalPdfReceipt(new Uint8Array(await result.blob.arrayBuffer())), {
      authorities, verifiedPages: pages,
    });
    expect(proof).toMatchObject({ status: "matched", mode: 4, originalPages: 2, finalPages: 3 });
  }, 30_000);

  it("fails account finalization explicitly when the required signer is missing", async () => {
    const file = await sourceFile();
    await expect(sealPdfInBrowser({ file, attestPages: vi.fn() })).rejects.toThrow("requires final PDF attestation");
    const prepared = await prepareAccountPdfSeal({ file, pageScalingStrategy: "seal-sheets" });
    await expect(prepared.finish([])).rejects.toThrow("requires final PDF attestation");
  }, 30_000);
});

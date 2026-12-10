import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { extractPdfPageTexts, renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { simulatePrintPhoto } from "../pdf/watermarkPreflight.js";
import { renderSealedPdf } from "../pdf/renderSealedPdf.js";
import { createPhotoScanPreparation } from "./photoScanPreparation.js";
import { createPageAlignedScanner, scanPageAlignedImage } from "./pageAlignedScan.js";
import { decodePhoto } from "./decodePhoto.js";
import { bannerFile, bannerReference, framedBanner, renderBanner } from "./testSupport/blackBannerFixture.js";

let sampledBuffers;
vi.mock("./paperColor.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, photoLuminance(image, offset) {
    sampledBuffers?.set(image.data.buffer, image.width * image.height);
    return actual.photoLuminance(image, offset);
  } };
});

describe("solid banners with reversed text", () => {
  // A 12–48 MP phone photo is expensive to copy, even when the copy
  // decodes perfectly. The smaller edge preview can lose faint modules.
  // Apply tint correction on read so the captured colors survive later review.
  // Separate inspection from decoding so geometry reads cannot satisfy the QR check.
  it.each([false, true])("samples the original photo for QR recovery (shared preparation: %s)", async shared => {
    const photo = framedBanner(await renderBanner("normal"));
    const tint = [240, 220, 190];
    for (let i = 0; i < photo.data.length; i += 4) {
      for (let c = 0; c < 3; c++) photo.data[i + c] = Math.round(photo.data[i + c] * tint[c] / 255);
    }
    const original = Buffer.from(photo.data);
    const preparation = shared ? createPhotoScanPreparation(photo) : undefined;
    const scanner = createPageAlignedScanner(photo, { preparation });
    sampledBuffers = new Map();
    try {
      expect(scanner.inspect().candidateCount).toBeGreaterThan(0);
      expect(sampledBuffers.size).toBe(2);
      expect(sampledBuffers.get(photo.data.buffer)).toBe(photo.width * photo.height);
      expect(Math.min(...sampledBuffers.values())).toBeLessThan(photo.width * photo.height);

      sampledBuffers.clear();
      const results = scanner.scan({ fullPageOnly: true, maxAttempts: 2 });
      expect(results.map(result => result.seal)).toEqual(bannerReference.seals);
      expect(Buffer.from(photo.data).equals(original)).toBe(true);
      expect(sampledBuffers.size).toBe(1);
      expect(sampledBuffers.get(photo.data.buffer)).toBe(photo.width * photo.height);
    } finally {
      sampledBuffers = undefined;
    }
  }, 20000);

  it.each(["control", "normal", "tall"])("recovers the exact signed %s page before and after print softening", async kind => {
    const image = await renderBanner(kind), original = Buffer.from(image.data);
    for (const softened of [false, true]) {
      const input = softened ? { ...image, ...simulatePrintPhoto(image) } : image;
      const results = scanPageAlignedImage(input);
      expect(results.map(result => result.seal), `${kind}, softened=${softened}`).toEqual(bannerReference.seals);
      await expect(verifyQRedSeals(results.map(result => result.seal), bannerReference.publicKey))
        .resolves.toMatchObject({ status: "VALID", signature_valid: true });
    }
    expect(Buffer.from(image.data).equals(original)).toBe(true);
  }, 20000);

  it.each(["normal", "tall"])("keeps the %s watermark with an instructed backup when navigation cannot fit", async kind => {
    const result = await renderSealedPdf({ file: bannerFile(kind), pageSealResults: [bannerReference],
      pagesWithText: [true], pageScalingStrategy: "watermark-sheets" });
    const layout = result.watermarkLayout[0];
    expect(layout).toMatchObject({ pageAligned: true });
    expect(result.sheetCount).toBe(1);
    expect(result.pageSealStrings).toEqual([bannerReference.seals]);
    const signed = await verifyQRedSeals(bannerReference.seals, bannerReference.publicKey);
    const image = await withPdfDocument(result.blob, pdf => renderPdfPage(pdf, 1));
    for (const softened of [false, true]) {
      const sample = softened ? { ...image, ...simulatePrintPhoto(image) } : image;
      const printed = scanPageAlignedImage(sample).map(found => found.seal);
      expect(printed, `${kind}, softened=${softened}`).toEqual(bannerReference.seals);
      await expect(verifyQRedSeals(printed, bannerReference.publicKey))
        .resolves.toMatchObject({ status: "VALID", signature_valid: true, content: signed.content });
    }
    const textByPage = await extractPdfPageTexts(result.blob);
    expect(textByPage).toHaveLength(2);
    // These page marks survive, but the small navigation QR does not. Sheet
    // mode must supply complete authenticated instructions without leaving a
    // bare caption that OCR cannot identify through a decoded navigation link.
    expect(layout.entry).toBeUndefined();
    expect(layout.entryText).toBeUndefined();
    expect(textByPage[0]).not.toContain("Verify at qred.org");
    expect(textByPage[1]).toContain("Open QRed.org");
    expect(result.sheetPages).toEqual([1]);
    await expect(verifySealCollection(result.sheetSeals, bannerReference.publicKey))
      .resolves.toMatchObject([{ status: "VALID", signature_valid: true, content: signed.content }]);
  }, 20000);

  it.each(["normal", "tall"])("recovers a framed %s page through the actual still-photo entry point", async kind => {
    const image = framedBanner(await renderBanner(kind)), original = Buffer.from(image.data);
    // Use the production scan budget; concurrent CI workers are not a phone
    // speed benchmark. Keep stage evidence if recovery exhausts that budget.
    const stages = [];
    const result = decodePhoto(image, { returnPayload: true, onStage: stage => stages.push(stage) });
    const seals = result.texts ?? (result.text ? [result.text] : []);
    expect(seals.length, JSON.stringify({ status: result.status, stages })).toBe(bannerReference.seals.length);
    expect(seals).toEqual(bannerReference.seals);
    await expect(verifyQRedSeals(seals, bannerReference.publicKey)).resolves.toMatchObject({ status: "VALID" });
    expect(Buffer.from(image.data).equals(original)).toBe(true);
  }, 70000);

  it("does not manufacture a seal when the watermark is completely covered", async () => {
    const image = await renderBanner("normal");
    for (let y = 108; y < 1476; y++) for (let x = 108; x < 1116; x++) {
      const i = (y * image.width + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 0;
    }
    expect(scanPageAlignedImage(image)).toEqual([]);
    expect(scanPageAlignedImage(image, { shouldContinue: () => false })).toEqual([]);
  });
});

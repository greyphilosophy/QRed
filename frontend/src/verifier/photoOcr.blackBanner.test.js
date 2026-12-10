import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import { expect, it, vi } from "vitest";
import { verifyQRedSeals } from "../qredVerifier.js";
import { bannerReference, framedBanner, renderBanner } from "../qr/testSupport/blackBannerFixture.js";
import { createPhotoOcrReader } from "./photoOcr.js";
import { preparePhotoReadingPixels } from "./photoReadingPixels.js";
import { comparePageReading } from "./photoReading.js";

// Adapt native canvas/worker transport only. Recognition, image preparation,
// localized retries and comparison are all the production implementations.
async function withReader(run, cornersForImage) {
  const model = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("ImageData", ImageData);
  const reader = createPhotoOcrReader(async (_language, _mode, options) => {
    const worker = await createWorker("eng", 1, { langPath: model, cacheMethod: "none", logger: options.logger });
    const recognize = worker.recognize;
    worker.recognize = (input, options, output) => {
      expect(options).toEqual({}); // No signed wording or OCR character hints.
      return recognize(input.toBuffer("image/png"), options, output);
    };
    return worker;
  }, async canvas => {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const { image, codes, corners } = preparePhotoReadingPixels(pixels);
    const copy = createCanvas(image.width, image.height);
    copy.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    return { canvas: copy, codes, corners: cornersForImage ? cornersForImage(canvas) : corners };
  });
  try { await run(reader); }
  finally { reader.dispose(); vi.unstubAllGlobals(); }
}

// A clipped punctuation box can block ordinary line recovery. Reread all
// original banner pixels without hints so an edit can contradict the seal.
it.each(["normal", "tall"])("reads the %s white banner and flags changed status text and digits with real offline OCR", async kind => {
  await withReader(async reader => {
    const verified = await verifyQRedSeals(bannerReference.seals, bannerReference.publicKey);
    expect(verified.status).toBe("VALID");
    const source = framedBanner(await renderBanner(kind));
    const captionEdit = await loadImage(readFileSync("../tests/fixtures/black-banner/changed-caption.png"));
    const batchEdit = await loadImage(readFileSync("../tests/fixtures/black-banner/changed-batch.png"));
    for (const changed of [false, true]) {
      const canvas = createCanvas(source.width, source.height), context = canvas.getContext("2d");
      context.putImageData(new ImageData(source.data.slice(), source.width, source.height), 0, 0);
      if (changed) {
        // Edit photographed pixels while retaining the original seal. These
        // crops use the PDF's embedded font, independent of host canvas fonts.
        context.drawImage(captionEdit, 144, 744);
        context.drawImage(batchEdit, 482, 438);
      }
      const before = Buffer.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
      const reading = await reader.read(canvas, () => {}, { text: verified.content,
        evidence: verified.evidence, pageNumber: 1 });
      const comparison = comparePageReading(verified.content, reading, canvas, verified.evidence, { pageNumber: 1 });
      const banner = reading.words.filter(word => word.bbox.y0 < 800 && word.bbox.y1 > 740).map(word => word.text).join(" ");
      expect(banner).toMatch(changed ? /\bOrientation Incomplete\b/ : /\bOrientation Complete\b/);
      if (changed) {
        expect(comparison.differences.some(d => /Complete/.test(d.expected) && /Incomplete/.test(d.observed))).toBe(true);
        expect(comparison.differences.some(d => /2037/.test(d.expected) && /2032/.test(d.observed))).toBe(true);
      } else {
        expect(comparison.differences.filter(d => /Orientation|Complete/.test(d.expected + " " + d.observed))).toEqual([]);
      }
      expect(Buffer.from(context.getImageData(0, 0, canvas.width, canvas.height).data).equals(before)).toBe(true);
    }
  });
}, 30000);

it.each(["pdf", "borderless", "inner-frame"])("locates missing banner lettering with known or independently anchored bounds (%s)", async kind => {
  await withReader(async reader => {
    const verified = await verifyQRedSeals(bannerReference.seals, bannerReference.publicKey);
    const source = await renderBanner("normal");
    const canvas = createCanvas(source.width, source.height), context = canvas.getContext("2d");
    context.putImageData(new ImageData(source.data, source.width, source.height), 0, 0);
    // Cover the banner so OCR has no lettering to locate, while retaining
    // the signed text and its position in the original document.
    // There is no photographed desk/border around a rendered PDF page.
    context.fillStyle = "white";
    context.fillRect(84, 684, 1056, 44);
    const reading = await reader.read(canvas, () => {}, { text: verified.content,
      evidence: verified.evidence, pageNumber: 1, pdfPage: kind === "pdf" });
    const comparison = comparePageReading(verified.content, reading, canvas, verified.evidence, { pageNumber: 1 });
    const missing = comparison.differences.find(d => d.expected.includes("Orientation Complete"));
    expect(missing).toBeTruthy();
    expect(comparison.status).not.toBe("matches");
    expect(comparison.lineAware).toBe(true);
    expect(missing.observed).toBe("");
    expect(missing.boxes).toHaveLength(1);
    expect(missing.boxes[0].y0).toBeGreaterThan(680);
    expect(missing.boxes[0].y1).toBeLessThan(730);
    if (kind === "borderless") expect(reading.corners).toBeNull();
    else expect(reading.corners).toHaveLength(4);
  }, kind === "inner-frame" ? ({ width, height }) => [
    // Simulate an interior frame being detected; keep real pixels and OCR.
    { x: width * .1, y: height * .1 }, { x: width * .9, y: height * .1 },
    { x: width * .9, y: height * .9 }, { x: width * .1, y: height * .9 },
  ] : undefined);
}, 30000);

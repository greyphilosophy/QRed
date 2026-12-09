// Acceptance gates for docs/WATERMARK_READABILITY_REQUIREMENTS.md.
// These exercise production placement, PDF drawing, image scanning and
// cryptographic verification. They are deliberately red until page-coordinate
// geometry and rectangular watermark recovery are actually implemented.
import { PDFDocument } from "pdf-lib";
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { planWatermarks } from "../pdf/watermarkPlacement.js";
import { stampWatermarks, WATERMARK_GRAY } from "../pdf/watermark.js";
import { renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { scanPdfPage } from "../verifier/scanPdf.js";
import { decodePhoto } from "./decodePhoto.js";
import { scanRectifiedSeal } from "./rectifiedSealScan.js";
import { DEFAULT_WATERMARK_MARGIN_POINTS, locatePaper, pageWatermarkRegions, scanPageAlignedImage,
  scanPageAlignedPreview } from "./pageAlignedScan.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const pageSize = { width: 612, height: 792 };
const margin = DEFAULT_WATERMARK_MARGIN_POINTS;

function blankPage() {
  const width = pageSize.width, height = pageSize.height;
  return {
    data: new Uint8ClampedArray(width * height * 4).fill(255),
    width, height, scale: 1,
    bounds: { x: 0, y: 0, width, height },
  };
}

function outputColor(data, offset, rgb) {
  data[offset] = rgb[0]; data[offset + 1] = rgb[1];
  data[offset + 2] = rgb[2]; data[offset + 3] = 255;
}

async function signed(content) {
  return createQRedSeals({
    privateKey, publicKey, content, encodingStrategy: "plaintext",
    timestamp: "2026-10-31T12:00:00Z",
    pageContext: { pageNumber: 1, pageCount: 1 },
  });
}

// This produces a real projective warp, not merely an axis-aligned resized QR.
// A printed rectangular sheet is photographed against a charcoal desk.
// Sheet coordinates and QR chunk boundaries are known only to this test
// renderer; the production scanner receives pixels, dimensions and NO hints.
function printAndPhotograph(seals, {
  width = 690, height = 900, ink = [65, 120, 235],
  tilted = true, finderBlocked = true, text = true,
  backdrop = [43, 43, 47], patternedBackdrop = false, shadowed = false,
  printGray = WATERMARK_GRAY, paperBase = 246, printerScale = 1,
  pageFormat = pageSize, legacyMargins = false, printerWarp = 0,
  lightTint = null, marginPoints = margin,
} = {}) {
  const symbols = seals.map(seal => createQRedQrSymbol(seal));
  if (![0, 1, 4].includes(symbols.length)) throw new Error("Fixture supports 0, 1 or 4 QR chunks");
  const boxes = symbols.length
    ? pageWatermarkRegions(symbols.length, pageFormat, { legacy: legacyMargins, marginPoints })
      .map(region => ({ x: region.x, y: region.y, w: region.width, h: region.height }))
    : [];
  // Projective mapping: x=(a+b*u+c*v)/(1+k*u+l*v),
  //                     y=(d+e*u+f*v)/(1+k*u+l*v).
  const a = 26, b = width - 65, c = tilted ? 11 : 0;
  const d = 21, e = tilted ? 14 : 0, f = height - 59;
  const k = tilted ? 0.08 : 0, l = tilted ? 0.035 : 0;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const offset = (py * width + px) * 4;
    const A = b - k * px, B = c - l * px;
    const C = e - k * py, D = f - l * py;
    const det = A * D - B * C;
    const rhsX = px - a, rhsY = py - d;
    const u = (rhsX * D - B * rhsY) / det;
    const v = (A * rhsY - rhsX * C) / det;
    if (u < 0 || v < 0 || u >= 1 || v >= 1) {
      const motif = (Math.floor(px / 29) * 5 + Math.floor(py / 37) * 7) % 9;
      outputColor(rgba, offset, patternedBackdrop
        ? (motif < 3 ? [160, 100, 180] : [48, 28, 76]) : backdrop);
      continue;
    }
    // Apply uneven lighting and slight deterministic photo noise.
    const paper = (shadowed ? 137 + 108 * u : paperBase) - 10 * v - 3 * u +
      ((px * 7 + py * 13) % 5 - 2);
    let value = paper;
    // Physical printer content is not guaranteed to occupy the same region
    // of the paper as the source PDF. Keep the paper corners unchanged while
    // independently shrinking the printed content.
    const baseU = 0.5 + (u - 0.5) / printerScale;
    const baseV = 0.5 + (v - 0.5) / printerScale;
    // Printer/camera distortion that differs across a single sheet, rather
    // than a uniform 97% shrink. This must be calibrated from visible QR
    // alignment patterns, not from a saved PDF or a global page homography.
    const sheetU = baseU + printerWarp * (baseV - 0.5) * (baseU - 0.5);
    const sheetV = baseV + printerWarp * (baseU - 0.5) ** 2;
    let localRow = -1, localCol = -1, matchedPart = -1;
    for (let part = 0; part < symbols.length; part++) {
      const box = boxes[part];
      if (sheetU < box.x || sheetU >= box.x + box.w ||
          sheetV < box.y || sheetV >= box.y + box.h) continue;
      const size = symbols[part].modules.size;
      localCol = Math.floor((sheetU - box.x) / box.w * size);
      localRow = Math.floor((sheetV - box.y) / box.h * size);
      value = paper * (symbols[part].modules.get(localRow, localCol) ? printGray : 1);
      matchedPart = part;
      break;
    }
    let pixel = [value, value, value];
    // Horizontal colored or black letter strokes cross modules but leave
    // exposed pixels elsewhere. Color is deliberately unrelated to QR bits.
    if (text && sheetU > 0.09 && sheetU < 0.91 && sheetV > 0.14 && sheetV < 0.86 &&
        (Math.floor(v * 760) % 27 < 3) && Math.floor(u * 600 / 13) % 4 !== 0) {
      pixel = ink;
    }
    // Deliberately obscure one entire finder. Generic finder detection cannot
    // be the sole way to establish coordinates; paper geometry must assist.
    if (finderBlocked && matchedPart === 0 && localRow >= 0 && localRow < 9 &&
        localCol >= 0 && localCol < 9) pixel = ink;
    outputColor(rgba, offset, pixel);
  }
  if (lightTint) for (let i = 0; i < rgba.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) rgba[i + channel] *= lightTint[channel];
  }
  return { data: rgba, width, height };
}

// Simulate a high-megapixel phone capture without changing the photographed
// content. The verifier must read ORIGINAL pixels; only page-edge detection
// is allowed to run on a bounded analysis preview.
function enlargedPhoto(source, factor = 5) {
  const width = source.width * factor, height = source.height * factor;
  const data = new Uint8ClampedArray(width * height * 4);
  const row = new Uint8ClampedArray(width * 4);
  for (let sy = 0; sy < source.height; sy++) {
    for (let sx = 0; sx < source.width; sx++) {
      const input = (sy * source.width + sx) * 4;
      for (let dx = 0; dx < factor; dx++) {
        row.set(source.data.subarray(input, input + 4), (sx * factor + dx) * 4);
      }
    }
    for (let dy = 0; dy < factor; dy++) {
      data.set(row, ((sy * factor + dy) * width) * 4);
    }
  }
  return { data, width, height };
}

function rotatePhoto(image, turns) {
  const width = turns % 2 ? image.height : image.width;
  const height = turns % 2 ? image.width : image.height;
  const data = new Uint8ClampedArray(image.data.length);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const [xx, yy] = turns === 1 ? [image.height - 1 - y, x]
      : turns === 2 ? [image.width - 1 - x, image.height - 1 - y]
      : [y, image.width - 1 - x];
    const offset = (y * image.width + x) * 4;
    data.set(image.data.subarray(offset, offset + 4), (yy * width + xx) * 4);
  }
  return { data, width, height };
}

// Camera roll with bilinear resampling; expand the canvas so the entire sheet
// remains visible. Production receives no rotation or renderer coordinates.
function rollPhoto(image, degrees) {
  const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  const width = Math.ceil(image.width * Math.abs(c) + image.height * Math.abs(s));
  const height = Math.ceil(image.height * Math.abs(c) + image.width * Math.abs(s));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = x - (width - 1) / 2, dy = y - (height - 1) / 2;
    const sx = c * dx + s * dy + (image.width - 1) / 2;
    const sy = -s * dx + c * dy + (image.height - 1) / 2;
    const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
    const offset = (y * width + x) * 4;
    if (ix < 0 || iy < 0 || ix + 1 >= image.width || iy + 1 >= image.height) {
      outputColor(data, offset, [43, 43, 47]);
      continue;
    }
    for (let channel = 0; channel < 3; channel++) {
      const at = (px, py) => image.data[(py * image.width + px) * 4 + channel];
      data[offset + channel] =
        (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) +
        (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
    }
    data[offset + 3] = 255;
  }
  return { data, width, height };
}

function sampleAtPagePoint(image, x, y) {
  const { bounds, scale, width, data } = image;
  const sx = Math.floor((x - bounds.x) * scale);
  const sy = Math.floor((bounds.y + bounds.height - y) * scale);
  return data[(sy * width + sx) * 4];
}

describe("watermark readability acceptance contract (requirements WM-01..08)", () => {
  it.each([12, 39])("recovers a dense rectangular seal through shadow and black text with radius %i", async searchRadius => {
    const content = "Independent corner recovery, local paper brightness, and untouched photo evidence. ".repeat(20).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, {
      width: 1200, height: 1600, ink: [25, 25, 25], finderBlocked: false,
      patternedBackdrop: true, shadowed: true, printerWarp: 0.025,
    });
    const original = photo.data.slice();
    const recovered = scanRectifiedSeal(photo, { searchRadius });
    expect(recovered?.seal).toBe(seals[0]);
    await expect(verifyQRedSeals([recovered.seal], publicKey)).resolves.toMatchObject({ status: "VALID", content });
    expect(Buffer.compare(Buffer.from(photo.data), Buffer.from(original))).toBe(0);
    expect(scanRectifiedSeal(photo, { shouldContinue: () => false })).toBeNull();
  }, 20000);

  it("[WM-02] enlarges a single QR over >=80% of usable letter-paper area, with rectangular cells", () => {
    const [box] = planWatermarks(blankPage(), [{ modules: { size: 177 } }]);
    const usableWidth = pageSize.width - margin * 2;
    const usableHeight = pageSize.height - margin * 2;
    expect(box.width * box.height / (usableWidth * usableHeight)).toBeGreaterThanOrEqual(0.80);
    expect(box.height / box.width).toBeGreaterThanOrEqual(1.15);
    expect(box.x).toBeGreaterThanOrEqual(margin);
    expect(box.y).toBeGreaterThanOrEqual(margin);
    expect(box.x + box.width).toBeLessThanOrEqual(pageSize.width - margin + 0.001);
    expect(box.y + box.height).toBeLessThanOrEqual(pageSize.height - margin + 0.001);
  });

  it("[WM-12] provides at least 0.75-inch clearance for every QR region on different paper sizes", () => {
    const sizes = [
      { width: 612, height: 792 },       // US Letter
      { width: 595.28, height: 841.89 }, // A4
      { width: 612, height: 1008 },      // US Legal
      { width: 841.89, height: 1190.55 }, // A3
    ];
    for (const size of sizes) {
      for (const count of [1, 4]) {
        const regions = pageWatermarkRegions(count, size);
        expect(regions).toHaveLength(count);
        const boxes = regions.map(region => ({
          left: region.x * size.width, right: (1 - region.x - region.width) * size.width,
          top: region.y * size.height, bottom: (1 - region.y - region.height) * size.height,
        }));
        for (const box of boxes) {
          expect(box.left).toBeGreaterThanOrEqual(margin - 0.001);
          expect(box.right).toBeGreaterThanOrEqual(margin - 0.001);
          expect(box.top).toBeGreaterThanOrEqual(margin - 0.001);
          expect(box.bottom).toBeGreaterThanOrEqual(margin - 0.001);
        }
        const first = regions[0], last = regions.at(-1);
        expect(first.x * size.width).toBeCloseTo(54, 3);
        expect(first.y * size.height).toBeCloseTo(54, 3);
        expect((1 - last.x - last.width) * size.width).toBeCloseTo(54, 3);
        expect((1 - last.y - last.height) * size.height).toBeCloseTo(54, 3);
      }
    }
  });

  it("[WM-12] refuses four version-40 watermarks if 0.75-inch margins make modules too small", () => {
    const symbols = Array.from({ length: 4 }, () => ({ modules: { size: 177 } }));
    expect(() => planWatermarks(blankPage(), symbols))
      .toThrow(/too dense|footer layout/i);
  });

  it("[WM-02] actually PRINTS the stretched module grid at its rectangular coordinates", async () => {
    const payload = (await signed("Rectangular watermark renderer check.")).seals[0];
    const qr = createQRedQrSymbol(payload);
    const box = { x: 54, y: 54, width: 504, height: 684 };
    const pdf = await PDFDocument.create();
    pdf.addPage([pageSize.width, pageSize.height]);
    await stampWatermarks(pdf, [{ boxes: [box], pageAligned: true }], [{ seals: [payload] }]);
    const file = new Blob([await pdf.save()], { type: "application/pdf" });
    const image = await withPdfDocument(file, instance => renderPdfPage(instance, 1, 2));
    const n = qr.modules.size;
    // One of the dark pixels in the bottom-left and top-right finder cores.
    for (const [row, col] of [[n - 4, 3], [3, n - 4]]) {
      expect(qr.modules.get(row, col)).toBeTruthy();
      const x = box.x + (col + 0.5) * box.width / n;
      const y = box.y + box.height - (row + 0.5) * box.height / n;
      const gray = sampleAtPagePoint(image, x, y);
      expect(Math.abs(gray - 230), `10% black finder module ${row},${col}`).toBeLessThanOrEqual(1);
    }
  }, 30000);

  it("[WM-01, WM-03, WM-05] recovers signed bytes from a perspective sheet with one unreadable finder", async () => {
    const content = ("PAGE COORDINATE CHALLENGE\n" + "Inventory and inspection text. ".repeat(25)).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, { ink: [223, 62, 67] });
    const { seals: recovered } = await scanPdfPage(photo);
    expect(recovered).toContain(seals[0]);
    await expect(verifyQRedSeals(recovered, publicKey)).resolves.toMatchObject({ status: "VALID", content });
  }, 120000);

  // On a light desk, the sheet's brightness can differ by only ~10 levels.
  // A large fixed 45-level threshold rejects those pages unnecessarily.
  it.each([
    ["light neutral tabletop", [229, 229, 229]],
    ["light blue tabletop", [226, 235, 244]],
  ])("[WM-01, WM-03] reads a page photographed against a %s", async (_label, backdrop) => {
    const content = "Pale-watermark-on-light-desk. ".repeat(18).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, { backdrop, ink: [52, 126, 220] });
    expect(locatePaper(photo)).toHaveLength(4);
    const { seals: recovered } = await scanPdfPage(photo);
    expect(recovered).toContain(seals[0]);
    await expect(verifyQRedSeals(recovered, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 45000);

  it("[WM-01] reads a >12MP photo without downsampling its QR module evidence", async () => {
    const content = "High resolution page coordinate challenge. ".repeat(16).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const image = enlargedPhoto(printAndPhotograph(seals, {
      backdrop: [222, 224, 226], ink: [217, 79, 90],
    }), 5);
    expect(image.width * image.height).toBeGreaterThan(12_000_000);
    const { seals: recovered } = await scanPdfPage(image);
    expect(recovered).toContain(seals[0]);
    await expect(verifyQRedSeals(recovered, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 90000);

  it("[WM-01, WM-03] recovers a signed rectangular watermark over patterned purple cloth and strong shadow", async () => {
    const content = "Strongly shaded physical-photo regression with purple patterned background. ".repeat(7).trim();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, {
      width: 850, height: 1120, ink: [64, 118, 235],
      patternedBackdrop: true, shadowed: true,
    });
    const recovered = await scanPdfPage(photo);
    expect(recovered.seals).toContain(seals[0]);
    await expect(verifyQRedSeals(recovered.seals, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it("[WM-03] calibrates to pale printed ink on gray-exposed paper", async () => {
    const content = "Printed low-contrast paper and ink test. ".repeat(17).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, {
      printGray: 0.925, paperBase: 208, ink: [210, 65, 80],
      finderBlocked: true,
    });
    const recovered = await scanPdfPage(photo);
    expect(recovered.seals).toContain(seals[0]);
    await expect(verifyQRedSeals(recovered.seals, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 30000);

  it.each([
    ["one QR", 1],
    ["four adjacent QRs", 4],
  ])("[WM-11] recalibrates PDF-to-paper print shrink for %s", async (_label, count) => {
    const content = count === 1
      ? "Printer alignment evidence. ".repeat(21).trimEnd()
      : "Four-quadrant printer-scale challenge. ".repeat(260).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(count);
    const photo = printAndPhotograph(seals, {
      width: count === 1 ? 690 : 1000, height: count === 1 ? 900 : 1300,
      printerScale: 0.97, text: false, finderBlocked: false,
    });
    const recovered = scanPageAlignedImage(photo).map(result => result.seal);
    expect(new Set(recovered)).toEqual(new Set(seals));
    await expect(verifyQRedSeals(recovered, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it.each([0, 1])("[WM-11] recovers independently warped 2x2 modules after %i quarter-turns using only photographed alignment patterns", async turns => {
    const content = "Physical printer warp signed-page challenge. ".repeat(120).trimEnd();
    // Match QRed's real 1-or-4 watermark policy: four v27 symbols, as in the
    // independently photographed 0.75-inch-margin print test. The verifier
    // still must discover the version from camera pixels alone.
    const { seals } = await createQRedSeals({
      privateKey, publicKey, content, encodingStrategy: "plaintext",
      timestamp: "2026-10-31T12:00:00Z",
      pageContext: { pageNumber: 1, pageCount: 1 },
      preferFourQrPage: true,
    });
    expect(seals).toHaveLength(4);
    const photo = printAndPhotograph(seals, {
      width: 1200, height: 1600, text: false, finderBlocked: false,
      printerScale: 0.97, printerWarp: 0.035,
    });
    const recovered = scanPageAlignedImage(turns ? rotatePhoto(photo, turns) : photo, { deep: true });
    expect(new Set(recovered.map(item => item.seal))).toEqual(new Set(seals));
    expect(recovered.some(item => item.code.refined)).toBe(true);
    for (const item of recovered) {
      expect(item.code.version).toBeGreaterThanOrEqual(7);
      expect(item.code.pageAligned).toBe(true);
    }
    await expect(verifyQRedSeals(recovered.map(item => item.seal).toReversed(), publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 90000);

  it.each([1, 2, 3])("[WM-01] recovers a full signed page after %i quarter-turns with an obscured finder", async turns => {
    const content = "Review photograph orientation and local grid refinement. ".repeat(28).trimEnd();
    const { seals } = await signed(content);
    const image = rotatePhoto(printAndPhotograph(seals, { width: 900, height: 1200 }), turns);
    const recovered = scanPageAlignedImage(image);
    expect(recovered.map(item => item.seal)).toEqual(seals);
    await expect(verifyQRedSeals(recovered.map(item => item.seal), publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it.each([0, 1])("[WM-11] gives a warped single watermark its own bounded refinement attempts after %i quarter-turns", async turns => {
    const content = "Review photograph orientation and local grid refinement. ".repeat(28).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const original = printAndPhotograph(seals, {
      width: 1200, height: 1600, text: false, finderBlocked: false,
      printerScale: 0.965, printerWarp: 0.015, tilted: false,
    });
    const photo = turns ? rotatePhoto(original, turns) : original;
    // The ordinary geometry really fails. Deep recovery must discover both
    // the page format and QR version from pixels, without expected bytes.
    expect(scanPageAlignedImage(photo)).toEqual([]);
    const recovered = scanPageAlignedImage(photo, { deep: true });
    expect(recovered.map(item => item.seal)).toEqual(seals);
    expect(recovered[0].code.refined).toBe(true);
    await expect(verifyQRedSeals(recovered.map(item => item.seal), publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it.each([-5, -2, 2, 5])("[WM-11] verifies a warped signed page with %i degrees of camera roll", async degrees => {
    const content = "Review photograph orientation and local grid refinement. ".repeat(28).trimEnd();
    const { seals } = await signed(content);
    const photo = rollPhoto(printAndPhotograph(seals, {
      width: 1200, height: 1600, text: false, finderBlocked: false,
      printerScale: 0.965, printerWarp: 0.015, tilted: false,
    }), degrees);
    const recovered = await scanPdfPage(photo);
    expect(recovered.seals).toEqual(seals);
    await expect(verifyQRedSeals(recovered.seals, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it.each([
    ["warm", [1, 0.95, 0.82]],
    ["cool", [0.82, 0.95, 1]],
  ])("[WM-03, WM-09] recovers a signed page through dark text under %s lighting", async (_label, lightTint) => {
    const content = "Review photograph orientation and local grid refinement. ".repeat(28).trimEnd();
    const { seals } = await signed(content);
    const photo = printAndPhotograph(seals, {
      width: 1200, height: 1600, ink: [25, 25, 25], finderBlocked: false,
      lightTint, patternedBackdrop: true,
    });
    const recovered = scanPageAlignedImage(photo, { deep: true });
    expect(recovered.map(item => item.seal)).toEqual(seals);
    await expect(verifyQRedSeals(recovered.map(item => item.seal), publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 90000);

  it("[WM-12] decodes a physically margin-safe A4 watermark from pixels alone", async () => {
    const content = "A4 paper; real 54pt (0.75in) QR clearance on all four sides. ".repeat(10).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, {
      width: 720, height: 1050, pageFormat: { width: 595.28, height: 841.89 },
    });
    const found = scanPageAlignedImage(photo).map(item => item.seal);
    expect(found).toContain(seals[0]);
    await expect(verifyQRedSeals(found, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it.each([
    ["upright A4", { width: 595.28, height: 841.89 }, 720, 1050, 0],
    ["quarter-turned A4", { width: 595.28, height: 841.89 }, 720, 1050, 1],
    ["landscape Letter", { width: 792, height: 612 }, 1100, 850, 0],
  ])("[WM-12] previews and checkpoints a full-page watermark on %s from photographed geometry",
    async (_label, pageFormat, width, height, turns) => {
      const content = "Full-page preview uses observed public patterns and photographed paper geometry. ".repeat(8).trimEnd();
      const { seals } = await signed(content);
      expect(seals).toHaveLength(1);
      const original = printAndPhotograph(seals, { width, height, pageFormat });
      const photo = turns ? rotatePhoto(original, turns) : original;
      const checkpoints = [];
      const recovered = scanPageAlignedPreview(photo, {
        onSeal: seal => checkpoints.push(seal),
        shouldContinue: () => checkpoints.length === 0,
      });
      expect(recovered.map(item => item.seal)).toEqual(seals);
      expect(checkpoints).toEqual(seals);
      expect(recovered[0].code).toMatchObject({ pageAligned: true });
      await expect(verifyQRedSeals(checkpoints, publicKey))
        .resolves.toMatchObject({ status: "VALID", content });
    }, 30000);

  it("[WM-05] does not invent a full-page preview seal on blank paper with foreground strokes", () => {
    const photo = printAndPhotograph([], { ink: [216, 86, 72], finderBlocked: false });
    expect(scanPageAlignedPreview(photo)).toEqual([]);
  });

  it("[WM-01, WM-12] reads an upright QR grid printed on landscape Letter paper", async () => {
    const content = "Landscape paper keeps the QR grid in its printed orientation. ".repeat(10).trimEnd();
    const { seals } = await signed(content);
    const photo = printAndPhotograph(seals, {
      width: 1100, height: 850, pageFormat: { width: 792, height: 612 },
    });
    const recovered = scanPageAlignedImage(photo).map(item => item.seal);
    expect(recovered).toEqual(seals);
    await expect(verifyQRedSeals(recovered, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it("[WM-12] decodes legacy 3%-margin sealed pages after the margin change", async () => {
    const content = "Earlier rectangular QRed print with legacy three-percent inset. ".repeat(8).trimEnd();
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const photo = printAndPhotograph(seals, {
      legacyMargins: true, printGray: 0.85, finderBlocked: false, text: false,
    });
    expect(scanPageAlignedImage(photo).map(item => item.seal)).toContain(seals[0]);
  }, 60000);

  it.each([
    ["Letter single", pageSize, 1],
    ["A4 single", { width: 595.28, height: 841.89 }, 1],
    ["Letter quartet", pageSize, 4],
    ["A4 quartet", { width: 595.28, height: 841.89 }, 4],
  ])("[WM-12] verifies a half-inch %s photograph without margin metadata", async (_name, pageFormat, count) => {
    const content = count === 1 ? "Content-aware watermark with half-inch margins. ".repeat(10).trimEnd()
      : "Four-quadrant signed page\n" + "QRed evidence-".repeat(700);
    const { seals } = await signed(content);
    expect(seals).toHaveLength(count);
    const photo = printAndPhotograph(seals, {
      width: 1200, height: 1600, marginPoints: 36, pageFormat, printerScale: 0.97,
    });
    const { seals: recovered } = await scanPdfPage(rotatePhoto(photo, 2));
    expect(new Set(recovered)).toEqual(new Set(seals));
    await expect(verifyQRedSeals(recovered, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 90000);

  it.each([["neutral", null], ["warm", [1, 0.95, 0.82]]])(
    "[WM-12] reads browser ImageData with inherited dimensions under %s light", async (_label, lightTint) => {
    const content = "Browser image dimensions survive paper calibration. ".repeat(10).trimEnd();
    const { seals } = await signed(content);
    const photo = printAndPhotograph(seals, { width: 1200, height: 1600,
      marginPoints: 36, lightTint });
    // Native browser ImageData exposes width/height through prototype getters.
    // Object spread copies its pixel buffer, but omits those dimensions.
    const imageData = Object.assign(Object.create({
      get width() { return photo.width; },
      get height() { return photo.height; },
    }), { data: photo.data });
    const recovered = scanPageAlignedImage(imageData, { deep: true }).map(item => item.seal);
    expect(recovered).toEqual(seals);
    await expect(verifyQRedSeals(recovered, publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
  }, 60000);

  it.each(["PDF", "photo"])("[WM-04, WM-05] reconstructs FOUR adjacent QR grids with no internal quiet zones through %s recovery", async source => {
    const content = "Four-quadrant signed page\n" + "QRed evidence-".repeat(700);
    const { seals } = await signed(content);
    expect(seals).toHaveLength(4);
    const photo = printAndPhotograph(seals, {
      width: 1000, height: 1300, ink: [61, 135, 225], tilted: true,
    });
    const recovered = source === "PDF"
      ? (await scanPdfPage(photo)).seals
      : decodePhoto(photo, { returnPayload: true }).texts;
    expect(new Set(recovered)).toEqual(new Set(seals));
    await expect(verifyQRedSeals(recovered.toReversed(), publicKey))
      .resolves.toMatchObject({ status: "VALID", content });
    await expect(verifyQRedSeals(seals.slice(1), publicKey))
      .resolves.toMatchObject({ status: "INCOMPLETE" });
  }, 120000);

  it("checkpoints a recovered quadrant before further page-aligned attempts", async () => {
    const { seals } = await signed("Four-quadrant signed page\n" + "QRed evidence-".repeat(700));
    expect(seals).toHaveLength(4);
    const photo = printAndPhotograph(seals, {
      width: 1000, height: 1300, ink: [61, 135, 225], tilted: true,
    });
    const checkpoints = [];
    const recovered = scanPageAlignedImage(photo, {
      deep: true,
      onSeal: seal => checkpoints.push(seal),
      shouldContinue: () => checkpoints.length === 0,
    });
    expect(checkpoints).toHaveLength(1);
    expect(seals).toContain(checkpoints[0]);
    expect(recovered.map(result => result.seal)).toEqual(checkpoints);
  }, 60000);

  it("[WM-05] never reports a signed seal on blank paper with colored foreground alone", async () => {
    const photo = printAndPhotograph([], { ink: [216, 86, 72], finderBlocked: false });
    expect((await scanPdfPage(photo)).seals).toEqual([]);
  }, 30000);

  it("[WM-03, WM-08] achieves >=4/5 signed recoveries and >=3 wins over finder-only baseline", async () => {
    const content = "WM08 reproducible color benchmark\n" + "A123/2026 - inspected.".repeat(45);
    const { seals } = await signed(content);
    expect(seals).toHaveLength(1);
    const variants = [
      ["red, tilted", [225, 68, 70], true],
      ["blue, tilted", [54, 111, 227], true],
      ["yellow, flat", [241, 214, 83], false],
      ["green, tilted", [75, 170, 103], true],
      ["black, flat", [24, 24, 24], false],
    ];
    let finderOnly = 0, pageAligned = 0;
    for (const [name, ink, tilted] of variants) {
      const photo = printAndPhotograph(seals, { ink, tilted, finderBlocked: true });
      // Both variants consume the same production page scanner's work
      // budget. The option is an explicit rollback switch for the new
      // page-aligned decoder, not a hint containing the original PDF layout.
      const legacy = await scanPdfPage(photo, { pageAligned: false });
      finderOnly += Number(legacy.seals.includes(seals[0]));
      const { seals: collected } = await scanPdfPage(photo, { pageAligned: true });
      if (collected.includes(seals[0])) {
        console.info(`WM-08 verified case: ${name}`);
        expect(await verifyQRedSeals(collected, publicKey)).toMatchObject({ status: "VALID", content });
        pageAligned++;
      }
    }
    // Report the real measured values; a successful visible QRED.ORG marker
    // or a synthetic geometry helper alone is not a successful signed page.
    console.info(`WM-08 signed page recoveries: finder-only=${finderOnly}/5, page-aligned=${pageAligned}/5`);
    expect(pageAligned).toBeGreaterThanOrEqual(4);
    expect(pageAligned - finderOnly).toBeGreaterThanOrEqual(3);
  }, 120000);
});

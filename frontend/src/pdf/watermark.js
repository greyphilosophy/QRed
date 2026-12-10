import { rgb, StandardFonts } from "pdf-lib";
import { createQRedQrSymbol, qredModuleCount } from "../qredQr.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { DEFAULT_WATERMARK_MARGIN_POINTS } from "../qr/watermarkLayout.js";
import { scanPageAlignedImage } from "../qr/pageAlignedScan.js";
import { qredPayloadFromScanResult } from "../qr/qrPayload.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { alignedFinderBoxes, alignedWatermarkBoxes, analyzeWatermarkPage, createFinderMarginChoice,
  planWatermarks, watermarkMarginForPage } from "./watermarkPlacement.js";
import { watermarkPlanningContextFor } from "./watermarkPlanning.js";
import { checkPalePrint, scanAllSealsFromPage, scanFramedSealFromPage, simulatePrintPhoto } from "./watermarkPreflight.js";

export { planWatermarks } from "./watermarkPlacement.js";

export { ENTRY_URL, ENTRY_QR_SIZE, createEntryQrSymbol } from "./navigationQr.js";
import { ENTRY_URL, ENTRY_QR_SIZE, ENTRY_PANEL_WIDTH as ENTRY_WIDTH, ENTRY_PANEL_HEIGHT as ENTRY_HEIGHT,
  ENTRY_QR_BOTTOM, createEntryQrSymbol } from "./navigationQr.js";
import { drawQrSymbol } from "./qrDrawing.js";
import { sealingCheckpoint } from "./sealingProgress.js";

// Ten-percent black on white paper. Multiply blending preserves black text.
export const WATERMARK_GRAY = 0.90;
const MARGIN = DEFAULT_WATERMARK_MARGIN_POINTS;

export function findEntryPlacement(image, { avoidBoxes = [], textOnly = false } = {}) {
  const { data, width, height, scale, bounds } = image;
  const entryHeight = textOnly ? 14 : ENTRY_HEIGHT;
  const sampledPaper = Array.from(data.subarray(0, 3));
  const background = textOnly && sampledPaper.every(channel => channel >= 230) ? sampledPaper : [255, 255, 255];
  const stride = width + 1;
  const ink = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] !== background[0] || data[i + 1] !== background[1] || data[i + 2] !== background[2]) row++;
      ink[(y + 1) * stride + x + 1] = ink[y * stride + x + 1] + row;
    }
  }
  // Bottom first, then top, then work inward. Favor the right corner so the
  // small navigation code usually stays outside the main body of the page.
  const ys = new Set([MARGIN, bounds.height - MARGIN - entryHeight]);
  for (let y = MARGIN; y <= bounds.height - MARGIN - entryHeight; y += 6) ys.add(y);
  for (const y of ys) {
    for (let x = bounds.width - MARGIN - ENTRY_WIDTH; x >= MARGIN; x -= 6) {
      if (y < MARGIN) continue;
      const left = Math.max(0, Math.floor((x - 3) * scale));
      const right = Math.min(width, Math.ceil((x + ENTRY_WIDTH + 3) * scale));
      const top = Math.max(0, Math.floor((bounds.height - y - entryHeight - 3) * scale));
      const bottom = Math.min(height, Math.ceil((bounds.height - y + 3) * scale));
      if (ink[bottom * stride + right] - ink[top * stride + right]
          - ink[bottom * stride + left] + ink[top * stride + left] !== 0) continue;
      const candidate = { x: bounds.x + x, y: bounds.y + y, width: ENTRY_WIDTH, height: entryHeight };
      // Protect legacy squares or the finders of page-aligned symbols.
      // Match the first-pass planner's 8-point entry clearance.
      const clearance = 8;
      if (avoidBoxes.some(box =>
        candidate.x < box.x + box.width + clearance && candidate.x + candidate.width > box.x - clearance &&
        candidate.y < box.y + box.height + clearance && candidate.y + candidate.height > box.y - clearance)) continue;
      return candidate;
    }
  }
  throw new Error("No clear space on the first page for the small qred.org code. Choose a footer layout or provide a PDF with a blank area at least 1.1 by 0.8 inches.");
}

// Once the actual signed QR geometry has passed preflight, look for a clear
// navigation-code position on the original page. Page-aligned watermarks may
// be covered by the optional entry panel, but the combined render must still
// pass exact-payload preflight. Legacy squares retain their quiet zones.
export async function findEntryForWatermark(file, boxes, { pageAligned = false, seals, errorCorrectionLevel,
  textOnly = false, signal, onProgress } = {}) {
  if (!boxes?.length) return null;
  const avoidBoxes = pageAligned && seals?.length === boxes.length
    ? alignedFinderBoxes(boxes, seals.map(seal => qredModuleCount(seal, errorCorrectionLevel))) : boxes;
  return withPdfDocument(file, async (pdf) => {
    await sealingCheckpoint({ signal, onProgress }, "placing", 1, pdf.numPages);
    const page = await pdf.getPage(1);
    const supported = page.userUnit === 1 &&
      page.getViewport({ scale: 2, rotation: 0 }).width *
      page.getViewport({ scale: 2, rotation: 0 }).height <= 12_000_000;
    if (!supported) { page.cleanup(); return null; }
    const image = await renderPdfPage(pdf, 1);
    try { return findEntryPlacement(image, { avoidBoxes, textOnly }); }
    catch { return null; }
  });
}

async function documentWatermarkMargin(source, progress, records, pageIndices, errorCorrectionLevel) {
  // Choose from the whole original document, even when planning only a subset
  // of its pages during a retry. A later narrow-margin page must also enlarge
  // earlier full-page watermarks. Discard each raster before reading the next.
  const choice = createFinderMarginChoice(), requested = new Set(pageIndices);
  for (let number = 1; number <= source.numPages; number++) {
    await sealingCheckpoint(progress, "placing", number, source.numPages);
    const page = await source.getPage(number);
    const viewport = page.getViewport({ scale: 2, rotation: 0 });
    if (page.userUnit !== 1 || viewport.width * viewport.height > 12_000_000) {
      page.cleanup();
      continue;
    }
    const image = await renderPdfPage(source, number);
    const margin = watermarkMarginForPage(image);
    if (margin < DEFAULT_WATERMARK_MARGIN_POINTS) return margin;
    const seals = records[number - 1]?.seals;
    if (seals?.length === 1 || seals?.length === 4) {
      const level = requested.has(number - 1) ? errorCorrectionLevel : "auto";
      choice.consider(image, seals.map(seal => qredModuleCount(seal, level)));
    }
  }
  return choice.marginPoints;
}

// Adaptive allocation needs the ORIGINAL foreground, never QR ink from a
// failed stamped attempt. Share this compact analysis with later placement
// retries, while releasing the source raster after the callback returns.
export async function analyzePdfWatermarkPage(file, index, { planningContext, signal, onProgress } = {}) {
  if (!Number.isInteger(index) || index < 0) throw new Error("Invalid watermark page index.");
  const context = watermarkPlanningContextFor(file, planningContext);
  const progress = { signal, onProgress };
  await sealingCheckpoint(progress);
  const cached = context?.getAnalysis(index);
  if (cached) return cached;
  return withPdfDocument(file, async source => {
    await sealingCheckpoint(progress, "placing", index + 1, source.numPages);
    const page = await source.getPage(index + 1);
    const viewport = page.getViewport({ scale: 2, rotation: 0 });
    if (page.userUnit !== 1 || viewport.width * viewport.height > 12_000_000) {
      page.cleanup();
      return null;
    }
    const image = await renderPdfPage(source, index + 1);
    await sealingCheckpoint(progress);
    const analysis = analyzeWatermarkPage(image);
    context?.rememberAnalysis(index, analysis);
    return analysis;
  });
}

export async function planPdfWatermarks(file, pageSealResults, pageIndices = pageSealResults.map((_, index) => index),
  { excludedLayouts = null, omitEntry = false, pageAlignedOnly = false, errorCorrectionLevel = "auto", planningContext, signal, onProgress } = {}) {
  const progress = { signal, onProgress };
  const context = watermarkPlanningContextFor(file, planningContext);
  const layouts = new Array(pageSealResults.length).fill(null);
  await withPdfDocument(file, async (source) => {
    // Legacy square retries do not use the page-aligned margin profile.
    let marginPoints = DEFAULT_WATERMARK_MARGIN_POINTS;
    if (pageIndices.some(index => !excludedLayouts?.[index])) {
      marginPoints = context?.marginPoints ??
        await documentWatermarkMargin(source, progress, pageSealResults, pageIndices, errorCorrectionLevel);
      context?.setMargin(marginPoints);
    }
    for (const index of pageIndices) {
      await sealingCheckpoint(progress, "placing", index + 1, source.numPages);
      const seals = pageSealResults[index].seals;
      if (seals.length > 4) throw new Error(`Page ${index + 1} needs too many watermarks. Choose a footer layout.`);
      const sourcePage = await source.getPage(index + 1);
      if (sourcePage.userUnit !== 1) { sourcePage.cleanup(); continue; }
      const viewport = sourcePage.getViewport({ scale: 2, rotation: 0 });
      if (viewport.width * viewport.height > 12_000_000) { sourcePage.cleanup(); continue; }
      const image = await renderPdfPage(source, index + 1);
      const symbols = seals.map(value => createQRedQrSymbol(value, { errorCorrectionLevel }));
      const previous = excludedLayouts?.[index];
      // A failed full-page grid contains every possible fallback square.
      // Its footprint must not exclude those candidates; overlap exclusion
      // applies only when retrying another content-avoiding square layout.
      const options = { excludeBoxes: previous?.pageAligned ? null : previous?.boxes ?? null,
        marginPoints, analysis: context?.getAnalysis(index),
        onAnalysis: analysis => {
          options.analysis = analysis;
          context?.rememberAnalysis(index, analysis);
        } };
      let boxes = null, pageAligned = false;
      // Establish a readable full-page grid first. Navigation is added as a
      // separately verified overlay after the signed watermark passes.
      if (!previous && (symbols.length === 1 || symbols.length === 4)) {
        try {
          const proposed = planWatermarks(image, symbols, null, options);
          // Only the standardized page-relative geometry can be decoded
          // without the signer sharing its placement. Four *legacy squares*
          // must not be mislabeled as four aligned quadrants.
          const standard = alignedWatermarkBoxes(symbols.length, image.bounds, marginPoints);
          const aligned = proposed.length === standard.length && proposed.every((box, i) =>
            ["x", "y", "width", "height"].every(key => Math.abs(box[key] - standard[i][key]) <= 0.05));
          if (aligned) { boxes = proposed; pageAligned = true; }
        } catch { /* Try the content-avoiding legacy layout below. */ }
      }
      let entry = null;
      if (!boxes && !pageAlignedOnly) {
        if (index === 0 && !omitEntry) {
          try { entry = findEntryPlacement(image); } catch { /* Optional navigation only. */ }
        }
        try { boxes = planWatermarks(image, symbols, entry, { ...options, preferPageAligned: false }); }
        catch {
          if (entry) {
            try { boxes = planWatermarks(image, symbols, null, { ...options, preferPageAligned: false }); entry = null; }
            catch { /* Safe footer fallback. */ }
          }
        }
      }
      if (boxes) layouts[index] = { boxes, ...(pageAligned ? { pageAligned: true } : {}), ...(entry ? { entry } : {}),
        ...(errorCorrectionLevel !== "auto" ? { errorCorrectionLevel } : {}) };
      sourcePage.cleanup();
    }
  });
  return layouts;
}

// Apply the already-selected geometry. If another page needs a footer, the
// document can be rebuilt without analyzing or selecting placements again.
export async function stampWatermarks(pdf, layouts, pageSealResults, progress = {}) {
  for (let index = 0; index < layouts.length; index++) {
    if (!layouts[index]) continue;
    await sealingCheckpoint(progress, "placing", index + 1, layouts.length);
    pageSealResults[index].seals.forEach((value, part) => {
      drawQrSymbol(pdf.getPage(index), createQRedQrSymbol(value, { errorCorrectionLevel: layouts[index].errorCorrectionLevel ?? "auto" }), layouts[index].boxes[part], layouts[index].gray ?? WATERMARK_GRAY, true,
        Boolean(layouts[index].pageAligned));
    });
  }
  await stampNavigation(pdf, layouts[0]);
}

export async function stampNavigation(pdf, layout) {
  const entry = layout?.entry;
  if (entry) {
    const page = pdf.getPage(0);
    // The box was checked against the original page: its white backing never
    // covers source content. On a full-page layout it may cover watermark
    // modules only if the resulting signed payload still passes preflight.
    page.drawRectangle({ ...entry, color: rgb(1, 1, 1) });
    // Keep the panel undecorated. Brackets are recognized as extra letters
    // and can join the caption, making our own output fail text comparison.
    drawQrSymbol(page, createEntryQrSymbol(),
      { x: entry.x + (entry.width - ENTRY_QR_SIZE) / 2, y: entry.y + ENTRY_QR_BOTTOM,
        width: ENTRY_QR_SIZE, height: ENTRY_QR_SIZE }, 0);
  }
  const captionBox = entry ?? layout?.entryText;
  if (captionBox) {
    const page = pdf.getPage(0);
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    const caption = "Verify at qred.org";
    // Bold keeps the URL's descender legible in the existing bounded caption
    // rereads while eight-point text still fits the checked panel.
    const size = 8;
    page.drawText(caption, { x: captionBox.x + (captionBox.width - font.widthOfTextAtSize(caption, size)) / 2,
      y: captionBox.y + 3, size, font, color: rgb(0, 0, 0) });
  }
}

export function crop(image, box) {
  const x = Math.max(0, Math.floor((box.x - image.bounds.x) * image.scale));
  const y = Math.max(0, Math.floor((image.bounds.y + image.bounds.height - box.y - box.height) * image.scale));
  const width = Math.min(image.width - x, Math.ceil(box.width * image.scale));
  const height = Math.min(image.height - y, Math.ceil(box.height * image.scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    const offset = ((y + row) * image.width + x) * 4;
    data.set(image.data.subarray(offset, offset + width * 4), row * width * 4);
  }
  return { data, width, height };
}

export async function readableEntry(image, entry, progress) {
  const qr = crop(image, entry);
  for (const sample of [qr, simulatePrintPhoto(qr)]) {
    await sealingCheckpoint(progress);
    if (scanQrImage(sample.data, sample.width, sample.height,
      { tryWatermark: false, shouldContinue: () => !progress.signal?.aborted })?.data !== ENTRY_URL) return false;
  }
  return true;
}

export async function checkWatermarks(bytes, layouts, pageSealResults, { onFailure = null, onPartial = null, signal, onProgress } = {}) {
  const progress = { signal, onProgress };
  const shouldContinue = () => !signal?.aborted;
  const failed = new Set();
  const fail = (index, reason) => {
    if (failed.has(index)) return;
    failed.add(index);
    onFailure?.(index, reason);
  };
  await withPdfDocument(new Blob([bytes], { type: "application/pdf" }), async (pdf) => {
    for (let index = 0; index < layouts.length; index++) {
      if (!layouts[index]) continue;
      await sealingCheckpoint(progress, "checking", index + 1, layouts.length);
      const image = await renderPdfPage(pdf, index + 1);
      if (layouts[index].entry && !await readableEntry(image, layouts[index].entry, progress)) {
        fail(index, "The small verification-link QR could not be read.");
      }
      if (layouts[index].pageAligned) {
        const expected = pageSealResults[index].seals;
        await sealingCheckpoint(progress);
        const observed = scanPageAlignedImage(image, { shouldContinue }).map(result => result.seal);
        await sealingCheckpoint(progress);
        const degraded = { ...simulatePrintPhoto(image), bounds: image.bounds, scale: image.scale };
        const softened = scanPageAlignedImage(degraded, { shouldContinue }).map(result => result.seal);
        signal?.throwIfAborted();
        if (!expected.every(value => observed.includes(value)) ||
            !expected.every(value => softened.includes(value))) {
          const parts = expected.map((seal, part) => observed.includes(seal) && softened.includes(seal) ? part : -1)
            .filter(part => part >= 0);
          if (parts.length) onPartial?.(index, parts, layouts[index]);
          fail(index, "The page-aligned watermark could not be recovered from the complete rendered page.");
        } else if (!failed.has(index)) {
          const parts = await checkPalePrint(image, layouts[index], expected, progress, shouldContinue);
          if (parts.length !== expected.length) {
            if (parts.length) onPartial?.(index, parts, layouts[index]);
            fail(index, "The watermark did not survive simulated low-contrast photography.");
          }
        }
        continue;
      }
      for (let part = 0; part < layouts[index].boxes.length; part++) {
        await sealingCheckpoint(progress);
        const qr = crop(image, layouts[index].boxes[part]);
        const code = scanQrImage(qr.data, qr.width, qr.height,
          { tryRescaling: false, maxAttempts: 3, shouldContinue });
        const expected = pageSealResults[index].seals[part];
        if (qredPayloadFromScanResult(code) !== expected) {
          fail(index, "The seal could not be read in the clean PDF.");
          break;
        }
        // A clean PDF render is too forgiving. Check a softened, slightly
        // shaded print-like image and require the complete signed payload.
        await sealingCheckpoint(progress);
        const photo = simulatePrintPhoto(qr);
        if (qredPayloadFromScanResult(scanQrImage(photo.data, photo.width, photo.height,
          { tryRescaling: false, maxAttempts: 3, shouldContinue })) !== expected) {
          fail(index, "The seal did not survive the simulated print test.");
          break;
        }
      }
      // A known-position crop is easier to decode than a photographed sheet.
      // Require the verifier to locate *every* seal on the full page as well.
      await sealingCheckpoint(progress);
      if (!failed.has(index) && !scanAllSealsFromPage(image, pageSealResults[index].seals,
        { entry: layouts[index].entry })) {
        // Full-page discovery is useful, but not mandatory: a person can
        // frame the pale watermark more closely with a phone camera.
        // A 40%-wider field of view still requires independent QR location,
        // and every code must yield its *exact* signed byte payload.
        let framedReadable = true;
        for (let part = 0; part < layouts[index].boxes.length; part++) {
          await sealingCheckpoint(progress);
          if (!scanFramedSealFromPage(image, layouts[index].boxes[part], pageSealResults[index].seals[part],
            { entry: layouts[index].entry })) { framedReadable = false; break; }
        }
        if (!framedReadable) fail(index, "The seal could not be located in a camera-framed view.");
      }
    }
  });
  signal?.throwIfAborted();
  return [...failed];
}

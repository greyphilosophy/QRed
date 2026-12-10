import { concatTransformationMatrix, PDFDocument, popGraphicsState, pushGraphicsState } from "pdf-lib";
import { visiblePageGeometry } from "./pageScaling.js";
import { placeManualSeal, checkManualSeal } from "./manualSeal.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { findEntryPlacement, stampNavigation, readableEntry } from "./watermark.js";
import { sealingCheckpoint } from "./sealingProgress.js";

async function placeNavigation(pdf, source, pdfBox, box) {
  const page = pdf.getPage(0);
  const { width, height, rotation, bounds: { left, bottom, right, top } } = visiblePageGeometry(page);
  if (!rotation) {
    const entry = findEntryPlacement(await source(), { avoidBoxes: [pdfBox] });
    await stampNavigation(pdf, { entry });
    return entry;
  }

  // Find a clear panel in the displayed orientation, then transform both the
  // drawing and its preflight rectangle into the original PDF crop.
  const image = await source({ upright: true });
  const avoid = { x: box.x, y: height - box.y - box.size, width: box.size, height: box.size };
  const entry = findEntryPlacement({ ...image, bounds: { x: 0, y: 0, width, height } }, { avoidBoxes: [avoid] });
  const matrix = {
    90: [0, 1, -1, 0, right, bottom],
    180: [-1, 0, 0, -1, right, top],
    270: [0, -1, 1, 0, left, top],
  }[rotation];
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
  try { await stampNavigation(pdf, { entry }); }
  finally { page.pushOperators(popGraphicsState()); }

  const [a, b, c, d, tx, ty] = matrix;
  const x = a * entry.x + c * entry.y + tx, y = b * entry.x + d * entry.y + ty;
  const dx = a * entry.width + c * entry.height, dy = b * entry.width + d * entry.height;
  return { x: Math.min(x, x + dx), y: Math.min(y, y + dy), width: Math.abs(dx), height: Math.abs(dy) };
}

// Manual positions are independent of automatic watermark retries. Apply them
// once, then read back the signed bytes from the combined rendered pages.
export async function renderManualPages({ file, sealedBytes, pageSealResults, policies, problems, needsBackup, progress }) {
  const { signal } = progress;
  const pdf = await PDFDocument.load(sealedBytes, { updateMetadata: false });
  const placed = new Map();
  await withPdfDocument(file, async original => {
    for (const [index, policy] of policies.entries()) {
      if (!policy.manual) continue;
      const number = index + 1;
      await sealingCheckpoint(progress, "placing", number, policies.length);
      let image;
      const source = async ({ upright = false } = {}) => {
        if (upright) {
          image = null;
          return renderPdfPage(original, number, 2, { reference: true });
        }
        return image ??= await renderPdfPage(original, number);
      };
      try {
        const pdfBox = await placeManualSeal(pdf.getPage(index), pageSealResults[index], policy.choice, { source, signal });
        const entry = !index && !needsBackup
          ? await placeNavigation(pdf, source, pdfBox, policy.choice.box) : null;
        placed.set(index, { pdfBox, entry });
      } catch (error) {
        signal?.throwIfAborted();
        problems.set(number, error.message);
      }
    }
  });
  await sealingCheckpoint(progress, "saving");
  const bytes = await pdf.save({ updateFieldAppearances: false });
  await withPdfDocument(new Blob([bytes], { type: "application/pdf" }), async output => {
    for (const [index, placement] of placed) {
      const number = index + 1;
      await sealingCheckpoint(progress, "checking", number, policies.length);
      try {
        const image = await renderPdfPage(output, number);
        if (placement.entry && !await readableEntry(image, placement.entry, progress)) {
          throw new Error("The verification link is unreadable. Choose a footer or separate seal pages.");
        }
        await checkManualSeal(image, pageSealResults[index], policies[index].choice, { signal, ...placement });
      } catch (error) {
        signal?.throwIfAborted();
        problems.set(number, error.message);
      }
    }
  });
  return bytes;
}

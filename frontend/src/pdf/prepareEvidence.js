import { loadPdfTools } from "./loadPdfTools.js";
import { manualPlacement, minimumFooter } from "./pageLayouts.js";
import { PageLayoutError } from "./pageLayoutError.js";
import { planPageEvidence } from "./pageEvidencePlan.js";

// Keys are owned by one file selection in the form. Only compact source
// evidence is reusable. Each seal attempt builds fresh commitments and QRs.
const selections = new WeakMap();

function preparationFor(owner, source, version, issuerDid, encodingStrategy) {
  if (!owner) return null;
  const previous = selections.get(owner);
  if (previous?.source === source && previous.version === version &&
      previous.issuerDid === issuerDid && previous.encodingStrategy === encodingStrategy) return previous;
  const next = { source, version, issuerDid, encodingStrategy, pages: new Map() };
  selections.set(owner, next);
  return next;
}

export async function prepareEvidence({ file, pageSizes, source, version, issuerDid, encodingStrategy, layouts, pageLayouts, compactSignature = true,
  preparationCache, signal, onProgress }) {
  signal?.throwIfAborted();
  const { reason, conflicts } = manualPlacement(version, pageLayouts);
  const problems = conflicts.map(pageNumber => ({ pageNumber, reason }));
  const layout = number => layouts[number - 1];
  for (const page of pageSizes) {
    try {
      minimumFooter(page, layout(page.pageNumber).mode, { version, issuerDid, compactSignature, pageCount: pageSizes.length, multiple: pageSizes.length > 1 });
    } catch (error) {
      problems.push({ pageNumber: page.pageNumber, reason: error.message });
    }
  }
  if (problems.length) throw new PageLayoutError(problems);
  const { readPdfPagesWithEvidence } = await loadPdfTools();
  const cache = compactSignature ? preparationFor(preparationCache, source, version, issuerDid, encodingStrategy) : null;
  const plans = await readPdfPagesWithEvidence(file, async page => {
    const { maxPageSeals, compactWatermarks, mode } = layout(page.pageNumber);
    try {
      const plan = await planPageEvidence(page, {
        version, issuerDid, compactSignature, pageCount: page.pageCount, multiple: page.pageCount > 1, encodingStrategy, maxPageSeals, compactWatermarks,
      });
      signal?.throwIfAborted();
      const { body, pageEvidence, text, hasPdfText, pageNumber, pageCount, ocrUnavailable } = plan;
      const compact = { body, pageEvidence, text, hasPdfText, pageNumber, pageCount, ocrUnavailable };
      if (cache && !ocrUnavailable) cache.pages.set(pageNumber, { mode, compact });
      return compact;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof PageLayoutError)) throw error;
      problems.push(...error.pageProblems);
      return null;
    }
  }, {
    signal, onProgress, captureBaseline: number => layout(number).captureBaseline,
    preparedPage(number, count) {
      const saved = cache?.pages.get(number);
      if (saved?.mode === layout(number).mode && saved.compact.pageCount === count) return saved.compact;
      return null;
    },
  });
  if (problems.length) throw new PageLayoutError(problems);
  return plans;
}

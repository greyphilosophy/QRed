import { planPdfWatermarks, stampWatermarks, checkWatermarks, findEntryForWatermark } from "./watermark.js";
import { tryStrongerWatermark } from "./adaptiveWatermark.js";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { MAX_PDF_SEALS } from "../sealBudget.js";
import { createDocumentBundle } from "../documentBundle.js";
import { qredQrPngDataUrl } from "../qredQr.js";
import { DEFAULT_PAGE_LAYOUT } from "./pageScaling.js";
import { resolveLayouts } from "./pageLayouts.js";
import { PageLayoutError } from "./pageLayoutError.js";
import { placeFooter } from "./footerPlacement.js";
import { renderManualPages } from "./renderManualPages.js";
import { appendSealSheets } from "./sealSheets.js";
import { sealingCheckpoint } from "./sealingProgress.js";
import { createWatermarkPlanningContext } from "./watermarkPlanning.js";

// Recheck each smaller placement on a fresh original. Never leave failed QR
// ink behind. An appended bundle backs up the entire signed document.
async function partialWatermark(file, records, index, recovered, progress) {
  const seals = records[index].seals;
  async function tryParts(parts, knownLayout) {
    const trial = records.slice();
    trial[index] = { seals: parts.map(part => seals[part]) };
    let layouts;
    if (knownLayout) {
      layouts = new Array(records.length).fill(null);
      layouts[index] = { ...knownLayout, boxes: parts.map(part => knownLayout.boxes[part]) };
    } else {
      layouts = await planPdfWatermarks(file, trial, [index], { omitEntry: true, ...progress });
    }
    if (!layouts[index]) return null;
    const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
    await stampWatermarks(pdf, layouts, trial, progress);
    await sealingCheckpoint(progress, "saving");
    const bytes = await pdf.save({ updateFieldAppearances: false });
    const failed = await checkWatermarks(bytes, layouts, trial, progress);
    return failed.length ? null : { parts, layout: layouts[index], record: trial[index] };
  }
  for (let count = seals.length - 1; count > 0; count--) {
    if (recovered?.parts.length === count) {
      const retained = await tryParts(recovered.parts, recovered.layout);
      if (retained) return retained;
    }
    const placed = await tryParts(Array.from({ length: count }, (_, part) => part));
    if (placed) return placed;
  }
  return null;
}

async function finishWithSheets(bytes, records, onPageParts, watermarkLayout, progress) {
  await sealingCheckpoint(progress, "placing");
  const firstWatermark = watermarkLayout?.[0];
  // A complete on-page watermark still needs a visible route to verification.
  // When the navigation QR cannot be retained, keep that watermark and put
  // the instruction on a complete document seal sheet, as this mode allows.
  const missingNavigation = firstWatermark && !firstWatermark.entry && !firstWatermark.entryText;
  const needsSheet = records.some(({ seals }, index) => onPageParts[index].length < seals.length) || missingNavigation;
  const bundle = needsSheet ? await createDocumentBundle(records) : null;
  const sheetSeals = bundle?.seals ?? [];
  const entries = sheetSeals.map((seal, part) => ({ part, total: sheetSeals.length, seal }));
  const { bytes: output, sheetCount } = await appendSealSheets(bytes, entries, records.length, progress);
  progress.signal?.throwIfAborted();
  return { blob: new Blob([output], { type: "application/pdf" }), watermarkLayout, sheetSeals,
    pageSealStrings: records.map(record => record.seals),
    bundle, sheetCount, sheetPages: needsSheet ? records.map((_, index) => index + 1) : [], footerPages: [], footerReasons: {} };
}

export async function qrPngBytes(value) {
  const dataUrl = await qredQrPngDataUrl(value, { margin: 4, width: 360 });
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// Placement only: no keys, signing callbacks, or mutable evidence plans.
export async function renderSealedPdf({ file, pageSealResults, pagesWithText, pageScalingStrategy = DEFAULT_PAGE_LAYOUT, pageLayouts, signal, onProgress }) {
  const progress = { signal, onProgress };
  const originalRecords = pageSealResults;
  // Retain every original signed record. Only an independently readable
  // transport replaces this per-call copy; callers' signing results stay immutable.
  pageSealResults = pageSealResults.slice();
  await sealingCheckpoint(progress, "placing");
  const policies = resolveLayouts(pageSealResults.length, pageScalingStrategy, pageLayouts);
  const problems = new Map();
  const sheets = policies.some(policy => policy.sheets);
  if (policies.every(policy => policy.mode === "seal-sheets")) {
    return finishWithSheets(await file.arrayBuffer(), pageSealResults, pageSealResults.map(() => []), null, progress);
  }
  const tryWatermarks = policies.some(policy => policy.watermark);
  if (tryWatermarks) progress.planningContext = createWatermarkPlanningContext(file);
  const watermarkRecords = pageSealResults.map((record, index) => ({ ...record,
    seals: policies[index].sheets ? record.seals.slice(0, MAX_PDF_SEALS) : record.seals }));
  const recovered = new Map();
  // A logo or embedded graphic does not make a text page unsuitable for a
  // watermark. Placement and rendered recovery determine which seals fit.
  // Image-only and blank pages go straight to the selected fallback.
  const fallbackPages = tryWatermarks
    ? pagesWithText.flatMap((hasText, index) => !hasText && policies[index].watermark ? [index + 1] : []) : [];
  // Only short reason labels are retained; never collect PDF text or scan data.
  const fallbackReasons = {};
  for (let index = 0; index < pagesWithText.length; index++) {
    if (!pagesWithText[index] && policies[index].watermark) fallbackReasons[index + 1] = "This page has no extractable text.";
  }
  let plannedWatermarkLayout = null;
  if (tryWatermarks) {
    const watermarkPages = pagesWithText.map((_, index) => index).filter(index => policies[index].watermark && pagesWithText[index]);
    if (watermarkPages.length) {
      plannedWatermarkLayout = await planPdfWatermarks(file, watermarkRecords, watermarkPages, progress);
      for (const index of watermarkPages) if (!plannedWatermarkLayout[index]) {
        fallbackPages.push(index + 1);
        fallbackReasons[index + 1] = "No safe watermark position was found.";
      }
    }
  }
  async function renderAttempt() {
    signal?.throwIfAborted();
    const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
    const font = policies.some(policy => policy.footer) ? await pdf.embedFont(StandardFonts.Helvetica) : null;
    const pages = pdf.getPages();
    if (pages.length !== pageSealResults.length) throw new Error("PDF page count changed while sealing");

    const watermarkLayout = plannedWatermarkLayout?.map((layout, index) => fallbackPages.includes(index + 1) ? null : layout) ?? null;
    if (watermarkLayout?.some(Boolean)) {
      await stampWatermarks(pdf, watermarkLayout, watermarkRecords, progress);
    }
    for (let pageIndex = pageSealResults.length - 1; pageIndex >= 0; pageIndex -= 1) {
      if (!policies[pageIndex].footer || watermarkLayout?.[pageIndex]) continue;
      await sealingCheckpoint(progress, "placing", pageIndex + 1, pageSealResults.length);
      try {
        await placeFooter(pdf, pageIndex, pageSealResults[pageIndex], policies[pageIndex], font);
      } catch (error) {
        signal?.throwIfAborted();
        problems.set(pageIndex + 1, error.message);
      }
    }

    await sealingCheckpoint(progress, "saving");
    const sealedBytes = await pdf.save({ updateFieldAppearances: false });
    let failed = [];
    const failureReasons = {};
    const survivingParts = new Map();
    if (watermarkLayout?.some(Boolean)) {
      failed = await checkWatermarks(sealedBytes, watermarkLayout, watermarkRecords, {
        ...progress,
        onFailure: (index, reason) => { failureReasons[index + 1] = reason; },
        onPartial: (index, parts, layout) => {
          survivingParts.set(index, parts);
          if (policies[index].sheets && parts.length > (recovered.get(index)?.parts.length || 0)) recovered.set(index, { parts, layout });
        },
      });
    }
    signal?.throwIfAborted();
    return { sealedBytes, watermarkLayout, failed, failureReasons, survivingParts };
  }
  // Keep the full-page footprint when modestly stronger ink is enough.
  // Bounded stronger-correction/transport retries follow before the existing
  // compact-layout fallback. Every adopted candidate passes the same checks.
  const triedAlternative = new Set();
  const triedStronger = new Set();
  const triedRepresentation = new Set();
  const adoptedRepresentations = new Set();
  const firstLayouts = plannedWatermarkLayout?.slice();
  const strongerGray = 0.87; // Previously used print strength for pages that fail at 10% ink.

  function adoptRepresentation(index, { record, layout }) {
    pageSealResults[index] = record;
    watermarkRecords[index] = record;
    plannedWatermarkLayout[index] = layout;
    adoptedRepresentations.add(index);
    recovered.delete(index);
  }

  function restoreOriginalTransport(index, { forCompactLayout = false } = {}) {
    const original = originalRecords[index];
    pageSealResults[index] = original;
    // A compact retry restores the initial watermark geometry and four-part
    // view. Mandatory-navigation footer fallback needs the full original
    // transport and excludes its watermark through fallbackPages instead.
    watermarkRecords[index] = forCompactLayout
      ? { ...original, seals: original.seals.slice(0, MAX_PDF_SEALS) } : original;
    if (forCompactLayout) plannedWatermarkLayout[index] = firstLayouts[index];
    adoptedRepresentations.delete(index);
    recovered.delete(index);
  }

  let triedWithoutEntry = false;
  let rendered;
  do {
    rendered = await renderAttempt();
    // If the first-page navigation QR interferes with signed-payload recovery,
    // remove it before trying another placement or extending the page.
    let entryless = null;
    const dropEntry = !triedWithoutEntry && rendered.failed.includes(0)
      && Boolean(plannedWatermarkLayout?.[0]?.entry);
    if (dropEntry) {
      triedWithoutEntry = true;
      entryless = await planPdfWatermarks(file, watermarkRecords, [0], { omitEntry: true, ...progress });
    }
    const strengthenFullPage = new Set(rendered.failed.filter(index =>
      !entryless?.[index] && plannedWatermarkLayout[index]?.pageAligned && !triedStronger.has(index)));
    const representations = new Map();
    for (const index of rendered.failed) {
      if (entryless?.[index] || strengthenFullPage.has(index) || !firstLayouts[index]?.pageAligned ||
          triedRepresentation.has(index)) continue;
      triedRepresentation.add(index);
      if (watermarkRecords[index].seals.length !== pageSealResults[index].seals.length) continue;
      const survived = rendered.survivingParts.get(index) ?? [];
      const candidate = await tryStrongerWatermark(file, watermarkRecords, index, progress, {
        layout: plannedWatermarkLayout[index],
        failedParts: watermarkRecords[index].seals.map((_, part) => part).filter(part => !survived.includes(part)),
      });
      if (candidate) representations.set(index, candidate);
    }
    const needAlternative = rendered.failed.filter(index =>
      !entryless?.[index] && !strengthenFullPage.has(index) && !representations.has(index) && !triedAlternative.has(index));
    for (const index of needAlternative) {
      if (adoptedRepresentations.has(index)) restoreOriginalTransport(index, { forCompactLayout: true });
    }
    for (const index of needAlternative) triedAlternative.add(index);
    let alternatives = null;
    if (needAlternative.length) {
      alternatives = await planPdfWatermarks(file, watermarkRecords, needAlternative, {
        ...progress,
        excludedLayouts: plannedWatermarkLayout,
        omitEntry: needAlternative.includes(0) && !plannedWatermarkLayout[0]?.entry,
      });
    }
    for (const index of rendered.failed) {
      if (entryless?.[index]) {
        plannedWatermarkLayout[index] = entryless[index];
        firstLayouts[index] = entryless[index];
      } else if (representations.has(index)) {
        adoptRepresentation(index, representations.get(index));
      } else if (strengthenFullPage.has(index) || (!alternatives?.[index] && !triedStronger.has(index))) {
        triedStronger.add(index);
        // Full-page layouts get this retry before shrinking. For an original
        // square, retain the existing preference for a light alternative.
        plannedWatermarkLayout[index] = { ...firstLayouts[index], gray: strongerGray };
      } else if (alternatives?.[index]) {
        plannedWatermarkLayout[index] = alternatives[index];
      } else if (!fallbackPages.includes(index + 1)) {
        fallbackPages.push(index + 1);
        fallbackReasons[index + 1] = rendered.failureReasons[index + 1] ?? "The watermark did not pass verification.";
      }
    }
  } while (rendered.failed.length);
  // An entry-free watermark may be perfectly readable even though the
  // first watermark+entry geometry failed. The old retry algorithm stopped
  // here, losing the navigation code despite ample space elsewhere.
  //
  // After the *signed watermark* passes, reuse its geometry and search the
  // original page for a navigation code. It may overlap full-page watermark
  // modules, but never original ink or legacy square quiet zones. Accept it
  // only if the complete, unchanged signed payload AND entry QR pass
  // preflight. Sheet mode supplies a complete instructed backup when that QR
  // cannot stay. A bare caption has no decoded navigation link by which the
  // verifier can distinguish it from document text. Footer modes retain their
  // smaller text-only instruction before extending the original page.
  if (rendered.watermarkLayout?.[0] && !rendered.watermarkLayout[0].entry) {
    const prior = plannedWatermarkLayout[0];
    for (const textOnly of policies[0].sheets ? [false] : [false, true]) {
      const entry = await findEntryForWatermark(file, prior.boxes, { pageAligned: prior.pageAligned, textOnly,
        seals: watermarkRecords[0].seals, errorCorrectionLevel: prior.errorCorrectionLevel, ...progress });
      if (!entry) continue;
      plannedWatermarkLayout[0] = { ...prior, [textOnly ? "entryText" : "entry"]: entry };
      try {
        const withEntry = await renderAttempt();
        if (!withEntry.failed.length) { rendered = withEntry; break; }
      } catch {
        signal?.throwIfAborted();
        // Footer modes can still try a smaller readable text instruction.
      }
      plannedWatermarkLayout[0] = prior;
    }
    if (policies[0].footer && !rendered.watermarkLayout[0].entry && !rendered.watermarkLayout[0].entryText) {
      // The instruction is mandatory. If even text cannot fit safely, use
      // the standard footer, which reserves space for the same caption.
      fallbackPages.push(1);
      restoreOriginalTransport(0);
      fallbackReasons[1] = "No readable position was available for the verification instruction.";
      rendered = await renderAttempt();
      if (rendered.failed.length) throw new Error("The sealed PDF could not retain readable verification instructions and watermarks.");
    }
  }
  for (const number of fallbackPages) {
    if (policies[number - 1].strict) problems.set(number, fallbackReasons[number]);
  }
  const onPageParts = watermarkRecords.map(({ seals }, index) =>
    !policies[index].sheets || rendered.watermarkLayout?.[index] ? seals.map((_, part) => part) : []);
  if (sheets) {
    let restored = false;
    for (const number of [...fallbackPages]) {
      const index = number - 1;
      if (!policies[index].sheets || !pagesWithText[index] || pageSealResults[index].seals.length < 2) continue;
      const partial = await partialWatermark(file, watermarkRecords, index, recovered.get(index), progress);
      if (!partial) continue;
      onPageParts[index] = partial.parts;
      watermarkRecords[index] = partial.record;
      plannedWatermarkLayout[index] = partial.layout;
      fallbackPages.splice(fallbackPages.indexOf(number), 1);
      restored = true;
    }
    if (restored) {
      rendered = await renderAttempt();
      for (const index of rendered.failed) problems.set(index + 1, rendered.failureReasons[index + 1] ?? "The partial watermark could not be verified.");
    }
  }
  const needsBackup = pageSealResults.some(({ seals }, index) => onPageParts[index].length < seals.length);
  const first = rendered.watermarkLayout?.[0];
  if (policies[0]?.strict && first && !first.entry && !first.entryText && !needsBackup) {
    problems.set(1, "No space for the verification instruction. Choose a footer or separate seal pages.");
  }
  let { sealedBytes, watermarkLayout } = rendered;
  if (policies.some(policy => policy.manual)) {
    sealedBytes = await renderManualPages({ file, sealedBytes, pageSealResults, policies, problems, needsBackup, progress });
  }
  if (problems.size) throw new PageLayoutError(Array.from(problems, ([pageNumber, reason]) => ({ pageNumber, reason })));
  const footerPages = policies.flatMap((policy, index) => policy.footer && !watermarkLayout?.[index] ? [index + 1] : []);
  const footerReasons = Object.fromEntries(footerPages.filter(number => fallbackReasons[number]).map(number => [number, fallbackReasons[number]]));
  const result = sheets ? await finishWithSheets(sealedBytes, pageSealResults, onPageParts, watermarkLayout, progress)
    : { blob: new Blob([sealedBytes], { type: "application/pdf" }), watermarkLayout,
      pageSealStrings: pageSealResults.map(record => record.seals) };
  return { ...result, footerPages, footerReasons };
}

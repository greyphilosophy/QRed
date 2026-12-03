import { PDFDocument } from "pdf-lib";
import { createQRedQrSymbol } from "../qredQr.js";
import { repackPageSeals, withPageSealTransport } from "../sealRepacking.js";
import { analyzePdfWatermarkPage, planPdfWatermarks, stampWatermarks, checkWatermarks, WATERMARK_GRAY } from "./watermark.js";
import { summarizeWatermarkObstruction } from "./watermarkObstruction.js";
import { watermarkAllocationCandidates } from "./watermarkAllocation.js";
import { sealingCheckpoint } from "./sealingProgress.js";

const strength = { 1: 0, 0: 1, 3: 2, 2: 3 }; // L, M, Q, H QR format bits.
const levels = [["H", 3], ["Q", 2], ["M", 1]];

// Rank stronger representations of the existing symbols before the four-piece
// H candidate. Repacking is independent of payload capacity:
// a record that fits one weak QR can still need four stronger printed QRs.
export async function* strongerWatermarkRepresentations(record) {
  if (![1, 4].includes(record.seals.length)) return;
  const current = record.seals.map(seal => createQRedQrSymbol(seal));
  for (const [level, rank] of levels) {
    if (!current.every(symbol => rank >= strength[symbol.errorCorrectionLevel.bit]) ||
        !current.some(symbol => rank > strength[symbol.errorCorrectionLevel.bit])) continue;
    try { record.seals.forEach(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: level })); }
    catch { continue; }
    yield { record, errorCorrectionLevel: level };
  }
  if (record.seals.length !== 1) return;
  let seals;
  try {
    seals = await repackPageSeals(record.seals);
    seals.forEach(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }));
  } catch { return; } // Partial sheet subsets and unsupported capacities retain their fallback.
  yield { record: withPageSealTransport(record, seals), errorCorrectionLevel: "H" };
}

// Test each representation on a fresh original. Preserve the exact part
// indexes surviving BOTH preflight images for a possible allocation retry.
async function checkRepresentation(file, records, index, record, layout, progress) {
  const trial = records.slice();
  trial[index] = record;
  const layouts = new Array(records.length).fill(null);
  layouts[index] = layout;
  const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  await stampWatermarks(pdf, layouts, trial, progress);
  await sealingCheckpoint(progress, "saving");
  const bytes = await pdf.save({ updateFieldAppearances: false });
  let survivingParts = [];
  const failed = await checkWatermarks(bytes, layouts, trial, {
    ...progress,
    onPartial: (page, parts) => { if (page === index) survivingParts = parts; },
  });
  return {
    accepted: !failed.length,
    failedParts: record.seals.map((_, part) => part).filter(part => !survivingParts.includes(part)),
  };
}

function reusableFourPartFailure(record, previous) {
  if (previous?.layout?.pageAligned && record.seals.length === 4 &&
      Array.isArray(previous.failedParts) && previous.failedParts.length > 0 && previous.failedParts.length < 4 &&
      record.seals.every(seal => createQRedQrSymbol(seal, {
        errorCorrectionLevel: previous.layout.errorCorrectionLevel ?? "auto",
      }).errorCorrectionLevel.bit === 2)) {
    return { record, layout: previous.layout, failedParts: previous.failedParts };
  }
  return null;
}

// Only a partly recovered four-H page pays for source analysis and the two
// unequal-allocation renders. Isolated failures never alter caller state.
async function tryUnequalWatermark(file, records, index, fourPartFailure, progress) {
  if (!fourPartFailure || fourPartFailure.failedParts.length === 4) return null;
  const { record, layout, failedParts } = fourPartFailure;
  const analysis = await analyzePdfWatermarkPage(file, index, progress);
  if (!analysis) return null;
  const obstruction = summarizeWatermarkObstruction(analysis, layout.boxes);
  let candidates;
  try {
    candidates = await watermarkAllocationCandidates(record.seals, {
      boxes: layout.boxes, failedParts, obstruction, maxCandidates: 2,
    });
  } catch {
    // Unsupported or incomplete transports retain the existing fallback.
    progress.signal?.throwIfAborted();
    return null;
  }
  for (const candidate of candidates) {
    await sealingCheckpoint(progress, "placing", index + 1, records.length);
    const allocated = withPageSealTransport(record, candidate.seals);
    const proposed = { ...layout, gray: WATERMARK_GRAY, errorCorrectionLevel: "H" };
    const result = await checkRepresentation(file, records, index, allocated, proposed, progress);
    if (result.accepted) return { record: allocated, layout: proposed };
  }
  return null;
}

// Test each candidate on a fresh original. Failed attempts never become the
// caller's live transport, layout or partial-recovery checkpoint. Stronger
// correction and balanced repacking run before source-aware allocation.
export async function tryStrongerWatermark(file, records, index, progress = {}, previous = null) {
  await sealingCheckpoint(progress);
  let triedExisting = false;
  let fourPartFailure = reusableFourPartFailure(records[index], previous);
  for await (const candidate of strongerWatermarkRepresentations(records[index])) {
    await sealingCheckpoint(progress, "placing", index + 1, records.length);
    // Pick the strongest level that fits both byte capacity and physical
    // module size. At most one such existing-layout candidate is rendered.
    const existing = candidate.record === records[index];
    if (existing && triedExisting) continue;
    const trial = records.slice();
    trial[index] = candidate.record;
    const layouts = await planPdfWatermarks(file, trial, [index], {
      ...progress, omitEntry: true, pageAlignedOnly: true,
      errorCorrectionLevel: candidate.errorCorrectionLevel,
    });
    if (!layouts[index]?.pageAligned) continue;
    const layout = { ...layouts[index], gray: WATERMARK_GRAY };
    if (existing) triedExisting = true;
    const result = await checkRepresentation(file, records, index, candidate.record, layout, progress);
    if (result.accepted) return { record: candidate.record, layout };
    if (candidate.errorCorrectionLevel === "H" && candidate.record.seals.length === 4) {
      fourPartFailure = { record: candidate.record, layout, failedParts: result.failedParts };
    }
  }
  return tryUnequalWatermark(file, records, index, fourPartFailure, progress);
}

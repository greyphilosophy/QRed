import { PDFDocument } from "pdf-lib";
import { createQRedQrSymbol } from "../qredQr.js";
import { repackPageSeals, withPageSealTransport } from "../sealRepacking.js";
import { planPdfWatermarks, stampWatermarks, checkWatermarks, WATERMARK_GRAY } from "./watermark.js";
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

// Test each candidate on a fresh original. Failed attempts never become the
// caller's live transport, layout or partial-recovery checkpoint.
export async function tryStrongerWatermark(file, records, index, progress = {}) {
  await sealingCheckpoint(progress);
  let triedExisting = false;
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
    layouts[index] = { ...layouts[index], gray: WATERMARK_GRAY };
    if (existing) triedExisting = true;
    const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
    await stampWatermarks(pdf, layouts, trial, progress);
    await sealingCheckpoint(progress, "saving");
    const bytes = await pdf.save({ updateFieldAppearances: false });
    const failed = await checkWatermarks(bytes, layouts, trial, progress);
    if (!failed.length) return { record: candidate.record, layout: layouts[index] };
  }
  return null;
}

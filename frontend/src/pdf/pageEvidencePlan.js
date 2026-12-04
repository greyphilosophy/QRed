import { encodePageEvidence, encodeVisualReference, PageEvidenceSizeError } from "../pageEvidence.js";
import { MAX_ENCODED_IDENTITY_BYTES } from "../attestation.js";
import { encodedBodyCandidates, selectBodyEncoding } from "../sealCompression.js";
import { chunkHeaderBytes, MAX_CHUNKS, sealEnvelopeOverhead, utf8 } from "../sealFormat.js";
import { evidenceBodyBudget, MAX_PDF_SEALS, recordCapacity, recordQrCount } from "../sealBudget.js";
import { qredPayloadCapacity } from "../qredQr.js";
import { isLetterSizedPage } from "./pageScaling.js";
import { MIN_FOOTER_MODULE_POINTS, planFooterLayout } from "./qrLayout.js";
export { evidenceBodyBudget } from "../sealBudget.js";

export async function encodedBodyLength(bytes, strategy = "automatic") {
  return selectBodyEncoding(await encodedBodyCandidates(bytes, strategy), strategy).payload_bytes;
}

function readableFooterCapacity(page, count, version) {
  // Watermark-eligible multipart pages use four balanced carriers even if
  // the record could fit two or three transport chunks.
  const printed = page.hasPdfText && count > 1 ? Math.max(4, count) : count;
  let layout;
  try {
    layout = planFooterLayout(page.width, printed, {
      legal: isLetterSizedPage(page.width, page.height), navigation: (page.pageNumber ?? 1) === 1,
    });
  } catch {
    // A small page can still take a watermark when it has no usable footer.
    // Keep that existing placement opportunity with its original record.
    return 0;
  }
  // A version-v symbol spans 17 + 4v modules with an additional 4 quiet
  // modules on each side. The printed footer uses the smallest fitting QR.
  const maxVersion = Math.min(40, Math.floor((layout.qrSize / MIN_FOOTER_MODULE_POINTS - 25) / 4));
  if (maxVersion < 1) return 0;
  const payload = qredPayloadCapacity(maxVersion);
  return printed === 1 ? payload : printed * (payload - chunkHeaderBytes(version));
}

export async function planPageEvidence(page, { attested = false, multiple = false, encodingStrategy = "automatic",
  maxPageSeals = MAX_PDF_SEALS, compactWatermarks = false } = {}) {
  const { text, width, height, lines, image, blank, ocrReadings, ocrBaseline } = page;
  const record = { text, width, height, blank };
  if (blank) {
    const body = encodePageEvidence(record);
    return { ...page, image: undefined, body, pageEvidence: body };
  }

  // An exact source reading is usable only with its signed line box. Size
  // this complete record before deciding how many QR pieces the page needs.
  if (ocrReadings?.length) {
    record.layout = { mode: 3, lines };
    record.ocrReadings = ocrReadings;
  }
  const originalRequired = ocrBaseline && compactWatermarks
    ? (record.layout ? encodePageEvidence(record) : utf8.encode(text)) : null;
  if (ocrBaseline) {
    record.layout = { mode: 3, lines };
    record.ocrBaseline = ocrBaseline;
  }
  // The new observation set is advisory. If the entire set would make a
  // previously usable layout overflow, replan exactly as for an older seal.
  // Do not silently remove the older required line readings or individual
  // baseline words. A malformed record or failed compression still fails.
  const withoutBaseline = () => planPageEvidence({ ...page, ocrBaseline: undefined, ocrBaselineOmitted: "capacity" },
    { attested, multiple, encodingStrategy, maxPageSeals, compactWatermarks });
  let chosen;
  try {
    chosen = record.layout ? encodePageEvidence(record) : null;
    if (chosen && ocrBaseline) {
      // zlib already compresses repeated SHA-256 bytes efficiently. A smaller
      // raw representation alone is not a win: compare the actual compressed
      // page bodies before choosing a new signed wire version.
      let compact;
      try { compact = encodePageEvidence({ ...record, ocrBaselineEncoding: 3 }); }
      catch (error) { if (!(error instanceof RangeError)) throw error; }
      if (compact && await encodedBodyLength(compact, encodingStrategy) <
          await encodedBodyLength(chosen, encodingStrategy)) {
        record.ocrBaselineEncoding = 3;
        chosen = compact;
      }
    }
  } catch (error) {
    if (ocrBaseline && error instanceof PageEvidenceSizeError) return withoutBaseline();
    throw error;
  }
  const requiredBody = chosen ?? utf8.encode(text);
  const baseLength = await encodedBodyLength(requiredBody, encodingStrategy);
  const minimumHeader = sealEnvelopeOverhead({ attested, multiple });
  const capacity = recordCapacity(maxPageSeals, attested);
  if (ocrBaseline && baseLength + minimumHeader + (attested ? MAX_ENCODED_IDENTITY_BYTES : 0) > capacity)
    return withoutBaseline();
  if (baseLength + minimumHeader > capacity) {
    const remedy = maxPageSeals < MAX_CHUNKS ? "Choose a layout with appended seal sheets." : "Split this page's content.";
    throw new Error(`PDF page ${page.pageNumber || 1} exceeds the ${maxPageSeals}-QR limit. ${remedy}`);
  }
  // Zero means an unknown signer identity could cross a size boundary.
  // It restricts optional additions and never removes required bytes.
  const budgetOptions = { attested, multiple, maxPageSeals };
  let budget = evidenceBodyBudget(baseLength, budgetOptions);
  if (originalRequired) {
    // An advisory observation must fit both the old QR allocation and the
    // readable fallback if this page fails its rendered watermark check.
    const originalLength = await encodedBodyLength(originalRequired, encodingStrategy);
    const version = attested ? "4" : "3";
    const count = recordQrCount(baseLength + minimumHeader, version);
    const maximumHeader = minimumHeader + (attested ? MAX_ENCODED_IDENTITY_BYTES : 0);
    budget = Math.min(budget, evidenceBodyBudget(originalLength, budgetOptions),
      readableFooterCapacity(page, count, version) - maximumHeader);
    if (baseLength > budget) return withoutBaseline();
  }
  if (text && !budget) return { ...page, image: undefined, body: requiredBody, pageEvidence: chosen };
  const fits = async evidence => {
    let bytes;
    try { bytes = encodePageEvidence(evidence); }
    catch (error) {
      if (error instanceof PageEvidenceSizeError) return null;
      throw error;
    }
    return await encodedBodyLength(bytes, encodingStrategy) <= budget ? bytes : null;
  };
  if (!chosen && text && lines.length && lines.length <= 65535) {
    // Spend on useful text coordinates first: boxes, byte coordinates, then
    // one-byte 16x16 line-start cells. Omit them altogether if nothing fits.
    for (const mode of [3, 2, 1]) {
      const layout = { mode, lines };
      const candidate = await fits({ ...record, layout });
      if (candidate) { record.layout = layout; chosen = candidate; break; }
    }
  }
  for (const tiles of [4096, 3072, 2304, 1728, 1296, 972, 729, 486, 324, 192, 96, 32]) {
    const aspect = width / height;
    const columns = Math.max(1, Math.min(255, Math.floor(Math.sqrt(tiles * aspect))));
    const rows = Math.max(1, Math.min(255, Math.floor(tiles / columns), Math.round(columns / aspect)));
    const visual = encodeVisualReference(image, columns, rows);
    const candidate = await fits({ ...record, visual });
    if (candidate) { chosen = candidate; break; }
  }
  if (!text && !chosen) throw new Error("Cannot fit a visual reference within this page's QR budget");
  return { ...page, image: undefined, body: chosen ?? requiredBody, pageEvidence: chosen };
}

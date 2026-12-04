import { encodeOcrBaseline, MAX_OCR_BASELINE_WORDS, OCR_BASELINE_PROFILE } from "../ocrBaseline.js";
import { MAX_OCR_BASELINE_PIXELS, ocrCropArea, ocrCropHash, ocrWitnessBox } from "../ocrBaselinePixels.js";
import { assignPhotoLines } from "../verifier/photoTextLayout.js";
import { boundedPhotoTokens, comparePhotoText } from "../verifier/photoTextComparison.js";

export async function buildSourceOcrBaseline({ text, lines }, words, context, signal) {
  signal?.throwIfAborted();
  const { width, height } = context.canvas;
  const rows = text.split("\n").filter(row => row.trim());
  if (!rows.length || lines.length !== rows.length || !words.length || words.length * rows.length > 2_048_000) return;
  // An overlarge page can still be sealed normally, without a partial baseline.
  try { boundedPhotoTokens(text, words); }
  catch (error) { if (error instanceof RangeError) return; throw error; }
  const layout = lines.map(({ x, y, width: w, height: h }, i) => {
    const x0 = x * width, y0 = y * height, x1 = (x + w) * width, y1 = (y + h) * height;
    return { text: rows[i], bbox: { x0, x1, y0, y1 }, polygon: [
      { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
    ] };
  });
  const assigned = assignPhotoLines(layout, words), covered = new Set(), disputed = new Map();
  assigned.forEach((line, lineNumber) => {
    for (const index of line.wordIndices) covered.add(index);
    if (!line.wordIndices.length || line.ambiguousAssignment) return;
    const observed = line.wordIndices.map(index => words[index]);
    const comparison = comparePhotoText(line.text, observed, { width, height });
    for (const difference of comparison.differences) {
      for (const index of difference.wordIndices) disputed.set(line.wordIndices[index], lineNumber);
    }
  });
  const selected = [], seenBoxes = new Set();
  for (const [index, word] of words.entries()) {
    if (covered.has(index) && !disputed.has(index)) continue;
    // A banner can be much wider than its lettering. OCR can include its
    // background in a word box, putting the center outside the signed row.
    // Partial overlap still belongs to the ordinary text comparison.
    const b = word.bbox;
    if (!covered.has(index) && b && layout.some(({ bbox: a }) =>
      b.x0 < a.x1 && b.x1 > a.x0 && b.y0 < a.y1 && b.y1 > a.y0)) continue;
    const token = typeof word.text === "string" && word.text.normalize("NFC");
    if (selected.length >= MAX_OCR_BASELINE_WORDS || !token || /[\s\p{Cc}\p{Cs}]/u.test(token) ||
        !Number.isInteger(word.confidence) || word.confidence < 0 || word.confidence > 100 ||
        !ocrCropArea(word.bbox, width, height)) return;
    const { x0, x1, y0, y1 } = word.bbox, key = `${x0},${y0},${x1},${y1}`;
    if (seenBoxes.has(key)) return;
    seenBoxes.add(key);
    selected.push({ line: disputed.get(index) ?? null, text: token, confidence: word.confidence, bbox: word.bbox });
  }
  if (!selected.length) return;
  const baseline = { profile: OCR_BASELINE_PROFILE, width, height, words: selected };
  let area = 0;
  const witnesses = new Map();
  for (const word of selected) {
    signal?.throwIfAborted();
    const box = ocrWitnessBox(word, lines, width, height);
    if (!box) return;
    const key = `${box.x0},${box.y0},${box.x1},${box.y1}`;
    if (!witnesses.has(key)) {
      area += ocrCropArea(box, width, height);
      if (area > MAX_OCR_BASELINE_PIXELS) return;
      const hash = await ocrCropHash(context, box);
      if (!hash) return;
      witnesses.set(key, hash);
    }
    word.inkHash = witnesses.get(key);
  }
  signal?.throwIfAborted();
  // Apply the actual wire limit including hashes; never truncate a disputed
  // region or attach only the convenient portion of a page's observations.
  try { encodeOcrBaseline(baseline, rows.length); }
  catch (error) { if (error instanceof RangeError) return; throw error; }
  return baseline;
}

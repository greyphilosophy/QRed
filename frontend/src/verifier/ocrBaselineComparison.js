import { MAX_OCR_BASELINE_WORDS, OCR_BASELINE_PROFILE } from "../ocrBaseline.js";
import { MAX_PHOTO_TOKENS } from "./photoTextComparison.js";
import { MAX_OCR_BASELINE_PIXELS, ocrCropHash, ocrWitnessBox } from "../ocrBaselinePixels.js";
import { assignPhotoLines, signedPhotoLayout } from "./photoTextLayout.js";

const edges = ["x0", "y0", "x1", "y1"];
const sameBox = (a, b) => a && b && edges.every(k => a[k] === b[k]);
const intersection = (a, b) => b && Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const area = b => (b.x1 - b.x0) * (b.y1 - b.y0);
const nfc = s => s.normalize("NFC");

// Only the original, whole-page reading participates. A retry that happens
// to reproduce signed wording is not a second observation of the baseline.
export async function observeSealedOcr(canvas, words, reference, corners, signal) {
  const evidence = reference.evidence, baseline = evidence?.ocrBaseline;
  if (baseline?.profile !== OCR_BASELINE_PROFILE || !baseline.words?.length || baseline.words.length > MAX_OCR_BASELINE_WORDS ||
      words.length > MAX_PHOTO_TOKENS || evidence.text !== reference.text) return undefined;
  const layout = signedPhotoLayout(reference.text, evidence, corners, canvas, words);
  if (!layout) return undefined;
  const pdf = reference.pdfPage === true;
  if (pdf && (canvas.width !== baseline.width || canvas.height !== baseline.height)) return undefined;
  const assignments = new Map();
  for (const [line, group] of assignPhotoLines(layout.lines, words).entries())
    for (const i of group.wordIndices) assignments.set(i, group.ambiguousAssignment ? -1 : line);
  const hashCache = new Map(), observations = [], missing = [], claimed = new Map();
  let hashedPixels = 0;
  for (const record of baseline.words) {
    signal?.throwIfAborted();
    const b = record.bbox;
    let box = b;
    if (!pdf) {
      const points = [[b.x0,b.y0],[b.x0,b.y1],[b.x1,b.y0],[b.x1,b.y1]]
        .map(([x,y]) => layout.project(x / baseline.width, y / baseline.height));
      box = { x0: Math.min(...points.map(p => p.x)), y0: Math.min(...points.map(p => p.y)),
        x1: Math.max(...points.map(p => p.x)), y1: Math.max(...points.map(p => p.y)) };
    }
    // An overwide OCR box can miss row assignment by its center but still
    // cover signed letters. It cannot be treated as independent artwork.
    if (record.line === null && layout.lines.some(line => intersection(box, line.bbox) > 0)) continue;
    const nearby = words.flatMap((word, i) => intersection(box, word.bbox) > 0 ? [i] : []);
    if (!nearby.length && pdf && record.line === null) missing.push({ text: record.text, box });
    // A logo may produce nearby overlapping word boxes. Only a second
    // candidate at this same location makes the association ambiguous.
    // Other overlapping observations retain their own independent findings.
    const candidates = nearby.filter(i => pdf ? sameBox(box, words[i].bbox) :
      intersection(box, words[i].bbox) >= .8 * Math.max(area(box), area(words[i].bbox)));
    if (candidates.length !== 1) continue;
    const i = candidates[0], w = words[i];
    if ((assignments.get(i) ?? null) !== record.line || nfc(w.text) !== record.text ||
        !Number.isFinite(w.confidence) || w.confidence < 0 || w.confidence > 100) continue;
    const item = { word: w, line: record.line, sourceConfidence: record.confidence, samePixels: false };
    claimed.set(i, (claimed.get(i) || 0) + 1);
    if (pdf) {
      const witness = ocrWitnessBox(record, evidence.layout.lines, baseline.width, baseline.height);
      if (witness) {
        const key = edges.map(e => witness[e]).join(":");
        if (!hashCache.has(key) && hashedPixels + area(witness) <= MAX_OCR_BASELINE_PIXELS) {
          hashedPixels += area(witness);
          hashCache.set(key, await ocrCropHash(canvas.getContext("2d", { willReadFrequently: true }), witness));
          signal?.throwIfAborted();
        }
        item.samePixels = typeof record.inkHash === "string" && hashCache.get(key) === record.inkHash;
      }
    }
    observations.push({ i, item });
  }
  return { observations: observations.filter(({i}) => claimed.get(i) === 1).map(({item}) => item), missing };
}

// The capture above retains the actual first-pass word object. Later retries
// create new word objects: never transfer corroboration across a replacement.
export function applySealedOcr(comparison, words, proof) {
  if (!proof || !comparison.lineAware) return;
  const byWord = new Map(proof.observations.map(item => [item.word, item]));
  const confirmed = new Set(), retained = new Set(), next = [], explained = new Set();
  for (const d of comparison.differences) {
    const indices = d.wordIndices;
    const observations = indices?.map(i => byWord.get(words[i]));
    if (!observations?.length || observations.some(o => !o)) {
      next.push(d); indices?.forEach(i => retained.add(i)); continue;
    }
    if (observations.every(o => o.samePixels)) {
      indices.forEach(i => confirmed.add(i)); continue;
    }
    // OCR agreement is useful even if a watermark or a rescan changed
    // pixels. It does not establish that a changed value could not give the
    // same OCR result. Show both readings, without an alteration verdict.
    next.push({ ...d, review: "sourceConsistent", observations: observations.map(o => ({
      text: o.word.text, before: o.sourceConfidence, now: o.word.confidence,
    })) });
    indices.forEach(i => { retained.add(i); explained.add(i); });
  }
  for (const { text, box } of proof.missing)
    next.push({ expected: "", observed: "", sourceReading: text, review: "missingObservation",
      boxes: [box], wordIndices: [], context: "" });
  if (!confirmed.size && !explained.size && !proof.missing.length) return;
  comparison.differences = next;
  for (const word of comparison.words) {
    if (confirmed.has(word.sourceIndex) && !retained.has(word.sourceIndex)) {
      word.status = "matched"; word.agrees = true; word.matchedSourcePixels = true;
    } else if (explained.has(word.sourceIndex) && !next.some(d => d.review !== "sourceConsistent" && d.wordIndices?.includes(word.sourceIndex))) {
      word.status = "uncertain";
    }
  }
  comparison.matchedCount = comparison.words.filter(w => w.status === "matched").length;
  comparison.differentCount = comparison.words.filter(w => w.status === "different").length;
  comparison.uncertainCount = comparison.words.filter(w => w.status === "uncertain").length;
  comparison.baselineMatchCount = comparison.words.filter(w => w.matchedSourcePixels).length;
  if (comparison.status !== "unreadable") comparison.status = next.some(d => !d.review && !d.typography && !d.spacing)
    ? "differences" : next.length || comparison.uncertainCount ? "uncertain" : "matches";
}

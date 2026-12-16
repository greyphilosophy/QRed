// Review decisions describe a person's observations. They never change an OCR
// result, signature verdict, or the signed reference, and are never persisted.
export const REVIEW_DECISIONS = { matches: "No difference", differs: "Difference found", unsure: "Can't tell" };
export const ORIGINALITY_DECISIONS = { matches: "Looks original", differs: "Looks added", unsure: "Can't tell" };

export function reviewTone(decision, initial = "uncertain") {
  if (!decision) return initial;
  return decision === "differs" ? "different" : decision === "matches" ? "matched" : "uncertain";
}

export function findingBoxes(difference, comparison) {
  return difference.boxes || (difference.wordIndices || []).flatMap(index => {
    const box = comparison?.words.find(word => word.sourceIndex === index)?.bbox;
    return box ? [box] : [];
  });
}

// Display context from the authenticated reference, never from the camera's
// reading. Repeated fragments stay unexpanded when their occurrence is unclear.
export function sealedPassage(difference, signedText = "") {
  const expected = difference.expected || "";
  const fallback = { before: "", expected, after: "" };
  if (!expected) return fallback;
  const uniqueIndex = (text, part) => {
    const index = text.indexOf(part);
    return index >= 0 && index === text.lastIndexOf(part) ? index : -1;
  };
  const target = expected.normalize("NFC");
  const context = (difference.context || expected).normalize("NFC");
  let start = uniqueIndex(context, target), source = context;
  if (start < 0) return fallback;
  const signed = signedText.normalize("NFC"), contextStart = uniqueIndex(signed, context);
  if (contextStart >= 0) { source = signed; start += contextStart; }
  // An isolated token such as 1 must not acquire the line containing 123.
  const wordCharacter = char => /[\p{L}\p{M}\p{N}]/u.test(char || "");
  const end = start + target.length;
  if (!difference.context && ((wordCharacter(target[0]) && wordCharacter(source[start - 1]))
    || (wordCharacter(target.at(-1)) && wordCharacter(source[end])))) return fallback;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const nextLine = source.indexOf("\n", end);
  return { before: source.slice(lineStart, start), expected,
    after: source.slice(end, nextLine < 0 ? source.length : nextLine) };
}

function reason(d) {
  if (d.review === "sourceConsistent") return "Same OCR reading at sealing";
  if (d.review === "missingObservation") return "Sealing-time reading not found";
  if (d.spacing) return "Word spacing";
  if (d.typography) return "Typography";
  if (d.review === "artwork") return "Unclear text or marks";
  if (/\d/u.test((d.expected || "") + (d.observed || ""))) return "Number or date";
  if (d.review === "firstReading") return "Conflicting readings";
  if (d.review) return "Unclear reading";
  if (!d.observed) return "Possible missing text";
  if (!d.expected) return "Possible extra text";
  return "Text to check";
}

// An OCR line may span separate columns. Partition only complete, located
// word sequences, using a gap of four word heights at the capture's scale.
function separateExtras(difference, byIndex) {
  if (difference.expected || !difference.observed || (difference.wordIndices?.length ?? 0) < 2 ||
      difference.boxes || difference.sourceReading || difference.observations)
    return [difference];
  const words = difference.wordIndices.map(i => byIndex.get(i));
  if (words.some(w => !w?.bbox || !w.text) || words.map(w => w.text).join(" ") !== difference.observed)
    return [difference];
  const groups = [];
  let bounds, height;
  for (const word of words) {
    const b = word.bbox;
    if (!bounds || Math.max(b.x0 - bounds.x1, bounds.x0 - b.x1, b.y0 - bounds.y1, bounds.y0 - b.y1)
        > 4 * Math.max(height, b.y1 - b.y0)) {
      groups.push([]);
      bounds = { ...b };
      height = b.y1 - b.y0;
    } else {
      bounds.x0 = Math.min(bounds.x0, b.x0); bounds.y0 = Math.min(bounds.y0, b.y0);
      bounds.x1 = Math.max(bounds.x1, b.x1); bounds.y1 = Math.max(bounds.y1, b.y1);
      height = Math.max(height, b.y1 - b.y0);
    }
    groups.at(-1).push(word);
  }
  return groups.length === 1 ? [difference] : groups.map(group => ({ ...difference,
    observed: group.map(w => w.text).join(" "), wordIndices: group.map(w => w.sourceIndex),
    boxes: group.map(w => w.bbox) }));
}

// Table rules can produce a very wide OCR box and several weak, overlapping
// "words" on that same engine line. Layout comparison can split them across
// signed columns. Keep all their text and boxes together for one decision.
function groupReviewDifferences(source) {
  const differences = source.differences || [], byIndex = new Map((source.words || []).map(w => [w.sourceIndex, w]));
  const lines = new Map(), merged = new Map(), used = new Set();
  for (const difference of differences) {
    if (difference.review === "sourceConsistent" || difference.expected || !difference.observed || /\d/u.test(difference.observed) || !difference.wordIndices?.length) continue;
    const words = difference.wordIndices.map(i => byIndex.get(i)), line = words[0]?.lineId;
    if (line == null || words.some(w => !w?.bbox || w.lineId !== line || !(w.confidence < 50))) continue;
    if (!lines.has(line)) lines.set(line, []);
    lines.get(line).push({ difference, words });
  }
  for (const groups of lines.values()) {
    if (groups.length < 2) continue;
    const words = groups.flatMap(g => g.words);
    const span = words.find(({ bbox: b, text }) => text.length <= 8 && b.x1 - b.x0 > 20 * (b.y1 - b.y0))?.bbox;
    if (!span) continue;
    const overlapping = groups.filter(group => group.words.every(({ bbox: b }) => {
      const x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2;
      return x >= span.x0 && x <= span.x1 && y >= span.y0 && y <= span.y1;
    }));
    if (overlapping.length < 2) continue;
    const members = overlapping.flatMap(g => g.words).sort((a, b) => a.sourceIndex - b.sourceIndex);
    if (members.length < 3) continue;
    const combined = { expected: "", observed: members.map(w => w.text).join(" "),
      wordIndices: members.map(w => w.sourceIndex), boxes: members.map(w => w.bbox), context: "" };
    if (overlapping.every(g => g.difference.review === "artwork")) combined.review = "artwork";
    merged.set(overlapping[0].difference, combined);
    overlapping.slice(1).forEach(g => used.add(g.difference));
  }
  return differences.filter(d => !used.has(d)).flatMap(d => merged.get(d) || separateExtras(d, byIndex));
}

export function checksSealedData({ difference, layer }) {
  return !layer && (Boolean(difference.expected) || difference.review === "missingObservation");
}

export function createReviewItems(comparison) {
  if (!comparison) return [];
  const items = [], duplicates = new Map();
  function add(id, difference, source, options = {}) {
    const boxes = findingBoxes(difference, source);
    const item = { id, difference: { ...difference, boxes }, reason: reason(difference),
      inspection: difference.review === "artwork", notes: [], ...options };
    // Identical readings at the same place share a decision. Different wording
    // or different geometry must remain separately reviewable, including faint
    // additions seen only before contrast enhancement.
    // A missing token has no photographed word. Its offset in the signed
    // text distinguishes repeated punctuation, even within the same line box.
    const missingPosition = difference.expected && !difference.observed && Number.isInteger(difference.referenceStart)
      ? [difference.referenceStart, difference.context] : null;
    const key = boxes.length || missingPosition
      ? JSON.stringify([difference.expected, difference.observed, boxes, missingPosition, item.inspection]) : null;
    const existing = key && duplicates.get(key);
    if (existing) {
      existing.notes.push(...item.notes);
      if (item.readings) { existing.readings = item.readings; existing.reason = item.reason; }
      return;
    }
    items.push(item);
    if (key) duplicates.set(key, item);
  }
  function addComparison(source, prefix) {
    const covered = new Set();
    for (const [index, d] of groupReviewDifferences(source).entries()) {
      (d.wordIndices || []).forEach(i => covered.add(i));
      add(`${prefix}-${index}`, d, source, { source: prefix,
        ...(d.review === "sourceConsistent" ? { inspection: true, showSignedText: Boolean(d.expected),
          readings: [
            { label: "Before sealing", text: d.observations.map(o => o.text + " (" + o.before + "/100)").join(" ") },
            { label: "Now", text: d.observations.map(o => o.text + " (" + o.now + "/100)").join(" ") },
          ] } : d.review === "missingObservation" ? { inspection: true,
          readings: [{ label: "Before sealing", text: d.sourceReading }, { label: "Now", text: "Not read" }] } : {}),
        notes: d.review === "sourceConsistent"
          ? [d.expected ? "OCR read the same characters in the same place before sealing. The image could not be confirmed pixel for pixel; check the wording here."
            : "QRed read the same marks here before sealing. Check the photo for any added text."]
          : d.review === "missingObservation"
            ? ["OCR saw a mark here before sealing. Check whether it is still visible."]
          : prefix === "original" ? ["The first reading found this. Check the original photo; contrast enhancement can hide pale marks."] : [],
      });
    }
    for (const word of source.words || []) {
      if (word.status !== "uncertain" || covered.has(word.sourceIndex)) continue;
      add(`${prefix}-word-${word.sourceIndex}`, { expected: word.agrees ? word.text : undefined,
        observed: word.text, wordIndices: [word.sourceIndex] }, source, {
        reason: /\d/u.test(word.text) ? "Unclear number or date" : "Unclear reading",
        inspection: !word.agrees, source: prefix,
        notes: ["The text reader was unsure about these characters. Check them on the paper."],
      });
    }
  }
  addComparison(comparison, "current");
  if (comparison.originalComparison) addComparison(comparison.originalComparison, "original");
  for (const [index, reading] of (comparison.retryReviews || []).entries()) {
    if (reading.readingOrder) {
      add(`reread-${index}`, { observed: reading.observed, boxes: reading.boxes }, comparison, {
        reason: "Reading location needs review", inspection: true,
        notes: ["Text was read in this area, but its place in the page's reading order is unclear. Compare the original photo with the sealed text."],
      });
      continue;
    }
    add(`reread-${index}`, { expected: reading.signedDate, observed: reading.original, boxes: reading.boxes }, comparison, {
      reason: reading.dateField ? "Conflicting date readings" : "Conflicting readings", inspection: !reading.signedDate,
      readings: [{ label: "First reading", text: reading.original },
        { label: "Closer reading", text: reading.observed + (reading.lowConfidence ? " (uncertain)" : "") }],
      notes: ["The two readings disagree. Compare the original photo with the signed reference."],
    });
  }
  function addMarkings(source, original = false) {
    for (const [index, marking] of (source.markings || []).entries()) {
      add(`${original ? "original-" : ""}marking-${index}`, marking, source, {
        reason: "QRed marking", inspection: true, marking: true,
        notes: original ? ["The first reading found this marking. Check the original photo for faint additions."] : [],
      });
    }
  }
  addMarkings(comparison);
  if (comparison.originalComparison) addMarkings(comparison.originalComparison, true);
  for (const [index, overlap] of (comparison.navigationOverlaps || []).entries()) {
    const { readings, ...difference } = overlap;
    add(`navigation-overlap-${index}`, difference, comparison, { reason: "QRed mark overlaps text", inspection: true,
      showSignedText: true,
      ...(readings ? { readings } : {}),
      notes: ["Check the signed text shown here against the original document. A QRed mark overlaps this area and may be hiding the words."],
    });
  }
  for (const [index, region] of (comparison.inkInspection?.regions || []).entries()) {
    add(`ink-${index}`, { boxes: [region.bbox] }, comparison, {
      reason: "Unread text or marks", inspection: true,
      notes: ["The photo contains marks here that were not included in the text reading. Inspect the original area and compare it with the sealed page."],
    });
  }
  if (comparison.inkInspection?.complete === false) {
    items.push({ id: "ink-incomplete", reason: "Inspect remaining areas", inspection: true,
      difference: { boxes: [] }, notes: ["The extra check for unread marks did not cover every area or return every candidate. Inspect the rest of the original page, including pale writing and handwritten additions."] });
  }
  if (comparison.contrastAssisted) {
    items.push({ id: "page-contrast", reason: "Pale text and marks", inspection: true,
      difference: { boxes: [] }, notes: ["A contrast-assisted reading was needed. Inspect the whole original page for pale text or marks that it may have missed."] });
  }
  for (const finding of comparison.pdfLayer?.items ?? []) {
    const { expected, observed, boxes } = finding.difference;
    const same = expected && observed && items.find(({ difference: d, layer }) =>
      !layer && d.expected === expected && d.observed === observed &&
      d.boxes?.some(a => boxes.some(b => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1)));
    if (same) {
      same.pdfConflict = true;
      same.notes.push("Possible hidden PDF text. The embedded text here also differs from the visible reading.");
    } else items.push(finding);
  }
  if (!items.length && comparison.status === "uncertain") {
    items.push({ id: "page-inspection", reason: "Inspect the original page", inspection: true,
      difference: { boxes: [] }, notes: ["The text check needs visual review. Compare the original page with the signed text, including pale marks and handwriting."] });
  }
  const priority = item => /number|date/i.test(item.reason) ? 0
    : /spacing|typography|marking|pale text/i.test(item.reason) ? 2 : 1;
  return items.sort((a, b) => Number(checksSealedData(b)) - Number(checksSealedData(a)) || priority(a) - priority(b));
}

export function currentReview(saved, page) {
  return saved && saved.comparison === page.comparison && saved.captureId === page.captureId
    && saved.reference === page.reference ? saved : { index: 0, decisions: {} };
}

export function reviewCounts(items, decisions = {}) {
  const counts = { total: items.length, reviewed: 0, matches: 0, differs: 0, unsure: 0, pending: 0 };
  for (const item of items) {
    const decision = decisions[item.id];
    if (Object.hasOwn(REVIEW_DECISIONS, decision)) { counts[decision]++; counts.reviewed++; }
    else counts.pending++;
  }
  return counts;
}

// Highlight character changes without editing either reading. Cap alignment
// work for long OCR fragments; the fallback highlights the changed middle.
export function changedCharacters(expected = "", observed = "") {
  const a = Array.from(expected), b = Array.from(observed);
  const sameA = new Set(), sameB = new Set();
  if (a.length * b.length <= 40000) {
    const columns = b.length + 1, table = new Uint16Array((a.length + 1) * columns);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
      table[i * columns + j] = a[i] === b[j] ? table[(i + 1) * columns + j + 1] + 1
        : Math.max(table[(i + 1) * columns + j], table[i * columns + j + 1]);
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { sameA.add(i++); sameB.add(j++); }
      else if (table[(i + 1) * columns + j] >= table[i * columns + j + 1]) i++;
      else j++;
    }
  } else {
    let first = 0, endA = a.length - 1, endB = b.length - 1;
    while (first < a.length && first < b.length && a[first] === b[first]) { sameA.add(first); sameB.add(first++); }
    while (endA >= first && endB >= first && a[endA] === b[endB]) { sameA.add(endA--); sameB.add(endB--); }
  }
  const parts = (chars, same) => chars.reduce((all, char, index) => {
    const changed = !same.has(index), previous = all.at(-1);
    if (previous?.changed === changed) previous.text += char;
    else all.push({ text: char, changed });
    return all;
  }, []);
  return { expected: parts(a, sameA), observed: parts(b, sameB) };
}

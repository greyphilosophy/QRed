import { MAX_PHOTO_TOKENS } from "./photoTextComparison.js";

export const validObservedBox = box => box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
  && box.x0 >= 0 && box.y0 >= 0 && box.x1 > box.x0 && box.y1 > box.y0;

const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const height = box => box.y1 - box.y0;
const sameRow = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) >= Math.min(height(a), height(b)) * .5;
const envelope = boxes => ({ x0: Math.min(...boxes.map(b => b.x0)), x1: Math.max(...boxes.map(b => b.x1)),
  y0: Math.min(...boxes.map(b => b.y0)), y1: Math.max(...boxes.map(b => b.y1)) });

// Validate the engine's existing order instead of sorting the page into a new
// one. A column reset or overlapping rows prevents a unique sequence slot.
// A wide-gap row cannot anchor insertion, but an unrelated form/header row
// must not invalidate a clear slot between continuous rows elsewhere.
function observedLines(words) {
  const lines = [];
  for (const [index, word] of words.entries()) {
    const box = word.bbox;
    if (!validObservedBox(box)) return null;
    const previous = lines.at(-1);
    if (!previous || box.y0 >= previous.box.y1) {
      lines.push({ start: index, end: index + 1, box, last: box, lineId: word.lineId });
      continue;
    }
    if (!sameRow(previous.box, box) ||
        (previous.lineId != null && word.lineId != null && previous.lineId !== word.lineId) || box.x0 < previous.last.x1) return null;
    previous.hasWideGap ||= box.x0 - previous.last.x1 > 4 * Math.max(height(previous.box), height(box));
    previous.box = envelope([previous.box, box]);
    previous.last = box;
    previous.end = index + 1;
  }
  return lines;
}

// Only original observed coordinates and the independent crop reading choose
// the insertion slot. Null means inspect the crop; it never means there was
// no ink. Returning the original array identifies an exact already-read crop.
export function insertObservedWords(words, reading, crop) {
  if (!reading.length || words.length + reading.length > MAX_PHOTO_TOKENS || !validObservedBox(crop) ||
      reading.some(word => !validObservedBox(word.bbox) || word.bbox.x0 < crop.x0 || word.bbox.y0 < crop.y0 ||
        word.bbox.x1 > crop.x1 || word.bbox.y1 > crop.y1)) return null;
  const readLines = observedLines(reading);
  if (readLines?.length !== 1 || readLines[0].hasWideGap) return null;
  const sameWord = (a, b) => a.text === b.text && validObservedBox(a.bbox) &&
    ["x0", "y0", "x1", "y1"].every(key => a.bbox[key] === b.bbox[key]);
  if (reading.every(word => words.some(existing => sameWord(existing, word)))) return words;
  const lines = observedLines(words);
  if (!lines || reading.some(word => words.some(existing => overlaps(existing.bbox, word.bbox)))) return null;
  if (!words.length) return [...reading];
  const box = readLines[0].box;
  const intersecting = lines.filter(line => line.box.y0 < box.y1 && line.box.y1 > box.y0);
  if (intersecting.length) {
    if (intersecting.length !== 1 || !sameRow(intersecting[0].box, box)) return null;
    const line = intersecting[0];
    if (line.hasWideGap) return null;
    let slot = line.start;
    while (slot < line.end && words[slot].bbox.x1 <= box.x0) slot++;
    if (slot < line.end && box.x1 > words[slot].bbox.x0) return null;
    const before = slot > line.start ? words[slot - 1].bbox : null;
    const after = slot < line.end ? words[slot].bbox : null;
    // A distant box on the same baseline may be another column. Require a
    // nearby word on both sides that exist, without changing either reading.
    if ((before && box.x0 - before.x1 > 4 * Math.max(height(before), height(box))) ||
        (after && after.x0 - box.x1 > 4 * Math.max(height(after), height(box)))) return null;
    return [...words.slice(0, slot), ...reading, ...words.slice(slot)];
  }
  const next = lines.findIndex(line => line.box.y0 >= box.y1);
  const lineIndex = next < 0 ? lines.length : next;
  const adjacent = [lines[lineIndex - 1], lines[lineIndex]].filter(Boolean);
  // A free-standing mark alongside the text has no established sequence slot.
  // Missing first/last lines need one horizontal anchor; a middle line needs
  // both. Signed line geometry is intentionally not consulted here.
  if (adjacent.some(line => line.hasWideGap || line.box.x0 >= box.x1 || line.box.x1 <= box.x0)) return null;
  const slot = next < 0 ? words.length : lines[next].start;
  return [...words.slice(0, slot), ...reading, ...words.slice(slot)];
}

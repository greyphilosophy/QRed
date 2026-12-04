import { pageHomography } from "../qr/pageAlignedScan.js";
import { boundedPhotoTokens, comparePhotoText, MAX_PHOTO_TOKENS, OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";

// Bound the work of assigning words to boxes. Pages with many short rows
// can use their stored readings within the same registration work limit.
const MAX_LAYOUT_PAIRS = 2_048_000;
export const MAX_PHOTO_LINE_HEIGHT = .15;

export function enclosingBox(boxes) {
  if (!boxes.length) return null;
  return { x0: Math.min(...boxes.map(b => b.x0)), y0: Math.min(...boxes.map(b => b.y0)),
    x1: Math.max(...boxes.map(b => b.x1)), y1: Math.max(...boxes.map(b => b.y1)) };
}

// A crop can replace only complete words from that reading. A clipped glyph
// can belong to a neighboring line or column.
export function indicesInsidePhotoCrop(words, box) {
  const indices = [];
  for (const [index, { bbox: b }] of words.entries()) {
    if (!b || b.x1 <= box.x0 || b.x0 >= box.x1 || b.y1 <= box.y0 || b.y0 >= box.y1) continue;
    if (b.x0 < box.x0 || b.x1 > box.x1 || b.y0 < box.y0 || b.y1 > box.y1) return null;
    indices.push(index);
  }
  return indices;
}

// Signed locations describe the ORIGINAL page. Coarse line starts and a
// different paper aspect (for example a Letter page extended with a Legal
// footer) are not enough to infer safe line boxes: keep sequence comparison.
export function signedPhotoLayout(text, evidence, corners, dimensions, words = []) {
  const detected = locateSignedLayout(text, evidence, corners, dimensions, words);
  if (detected || !corners) return detected;
  // Edge detection can find an inner frame instead of the paper. Retry the
  // full image only through the strictly anchored borderless path below.
  return locateSignedLayout(text, evidence, null, dimensions, words);
}

function locateSignedLayout(text, evidence, corners, { width, height }, words) {
  const lines = text.split("\n").filter(line => line.trim());
  const borderless = !corners;
  if (borderless) {
    // Image bounds are a candidate for an edge-to-edge scan, not evidence of
    // a page boundary. Require matching aspect and a calibrated transform.
    if (![width, height, evidence?.width, evidence?.height].every(value => Number.isFinite(value) && value > 0)
      || Math.abs(Math.log((width / height) / (evidence.width / evidence.height))) > .02) return null;
    corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
  }
  if (evidence?.text !== text || evidence.layout?.mode !== 3 || lines.length > MAX_PHOTO_TOKENS
      || words.length > MAX_PHOTO_TOKENS || lines.length * words.length > MAX_LAYOUT_PAIRS
      || !Array.isArray(evidence.layout.lines) || evidence.layout.lines.length !== lines.length || corners?.length !== 4
      || corners.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)
        || p.x < 0 || p.y < 0 || p.x > width || p.y > height)) return null;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const ratio = (distance(corners[0], corners[1]) + distance(corners[2], corners[3]))
    / (distance(corners[0], corners[3]) + distance(corners[1], corners[2]));
  if (!Number.isFinite(ratio) || Math.abs(Math.log(ratio / (evidence.width / evidence.height))) > .15) return null;
  const mapping = pageHomography(corners);
  if (!mapping) return null;
  if (evidence.layout.lines.some(box => !box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)
    || box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 || box.height > MAX_PHOTO_LINE_HEIGHT
    || box.x + box.width > 1.001 || box.y + box.height > 1.001)) return null;
  const adjustment = words.length ? printAdjustment(lines, evidence.layout.lines, words, mapping) : null;
  if (borderless && !adjustment) return null;
  const project = (x, y) => adjustment ? mapping(x * adjustment.scale + adjustment.x,
    y * adjustment.scale + adjustment.y + adjustment.tilt * x) : mapping(x, y);
  const readings = new Map((evidence.ocrReadings || []).map(entry => [entry.line, entry.observed]));
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const box = evidence.layout.lines[i];
    const polygon = [[box.x, box.y], [box.x + box.width, box.y],
      [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]].map(([x, y]) => project(x, y));
    const bounds = enclosingBox(polygon.map(p => ({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })));
    result.push({ text: lines[i], polygon, bbox: bounds, wordIndices: [], sourceReading: readings.get(i) });
  }
  // A page border alone cannot establish the position of printed content.
  // Without a calibrated print transform, require several independently read
  // lines to confirm the unadjusted geometry; otherwise keep the old comparison.
  if (words.length && !adjustment) {
    const anchors = assignPhotoLines(result, words).filter(line => compact(line.text)
      === compact(line.wordIndices.map(i => words[i].text).join(" ")));
    if (anchors.length < Math.min(lines.length, 2)) return null;
  }
  return { lines: result, project };
}

export function signedPhotoLines(...args) {
  return signedPhotoLayout(...args)?.lines || null;
}

const compact = text => text.normalize("NFC").replace(/\s/gu, "");

function pagePoint(mapping, x, y) {
  let u = .5, v = .5;
  for (let i = 0; i < 6; i++) {
    const p = mapping(u, v), px = mapping(u + .001, v), py = mapping(u, v + .001);
    const a = (px.x - p.x) / .001, b = (py.x - p.x) / .001;
    const c = (px.y - p.y) / .001, d = (py.y - p.y) / .001, determinant = a * d - b * c;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-6) return null;
    u += (d * (x - p.x) - b * (y - p.y)) / determinant;
    v += (a * (y - p.y) - c * (x - p.x)) / determinant;
  }
  return Number.isFinite(u) && Number.isFinite(v) ? { x: u, y: v } : null;
}

// A signed thumbnail can establish that ink was already present beneath an
// unlisted OCR word. Its resolution cannot authenticate those letters.
export function overlapsReferenceInk(box, project, raster) {
  if (!box || !raster) return false;
  const corners = [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]]
    .map(([x, y]) => pagePoint(project, x, y));
  if (corners.some(p => !p || p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1)) return false;
  const xs = corners.map(p => p.x * raster.width), ys = corners.map(p => p.y * raster.height);
  const left = Math.floor(Math.min(...xs)), right = Math.ceil(Math.max(...xs));
  const top = Math.max(0, Math.floor(Math.min(...ys)) - 1);
  const bottom = Math.min(raster.height, Math.ceil(Math.max(...ys)) + 1);
  const columns = Math.min(right - left, 24), rows = Math.min(bottom - top, 12);
  if (columns < 3 || rows < 1) return false;
  let inkColumns = 0;
  for (let col = 0; col < columns; col++) {
    const x = left + Math.floor((col + .5) * (right - left) / columns);
    for (let row = 0; row < rows; row++) {
      const y = top + Math.floor((row + .5) * (bottom - top) / rows);
      // One grayscale quantization step below white in the signed codebook.
      if (raster.data[4 * (y * raster.width + x)] <= 238) { inkColumns++; break; }
    }
  }
  return inkColumns >= columns * .65;
}

// Printer fit-to-page scales/offsets the entire document inside the paper.
// Exact, distinctive OCR anchors estimate ONE bounded global transform. No
// individual row can move to whichever amount or wording happens to match.
function printAdjustment(textLines, boxes, words, mapping) {
  const grouped = new Map();
  for (const word of words) {
    if (word.lineId === undefined || !word.bbox) continue;
    if (!grouped.has(word.lineId)) grouped.set(word.lineId, []);
    grouped.get(word.lineId).push(word);
  }
  const keys = textLines.map(compact), counts = new Map(), anchors = [];
  for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  for (let i = 0; i < keys.length && anchors.length < 48; i++) {
    const key = keys[i];
    if (key.length < 8 || key.length > 250 || !/[\p{L}]{3}/u.test(key) || counts.get(key) !== 1) continue;
    const matches = [];
    for (const group of grouped.values()) for (let first = 0; first < group.length; first++) {
      let observed = "";
      for (let last = first; last < Math.min(group.length, first + 32); last++) {
        observed += compact(group[last].text);
        if (!key.startsWith(observed)) break;
        // Confidence still controls the comparison verdict. For registration,
        // an exact, unique whole-line reading can locate faint text too.
        if (observed === key) { matches.push(enclosingBox(group.slice(first, last + 1).map(w => w.bbox))); break; }
      }
    }
    if (matches.length !== 1) continue;
    const observed = matches[0], expected = boxes[i];
    const point = pagePoint(mapping, (observed.x0 + observed.x1) / 2, (observed.y0 + observed.y1) / 2);
    if (point) anchors.push({ x: expected.x + expected.width / 2, y: expected.y + expected.height / 2, point });
  }
  let best = null;
  for (let i = 0; i < anchors.length; i++) for (let j = i + 1; j < anchors.length; j++) {
    const a = anchors[i], b = anchors[j];
    if (Math.abs(b.y - a.y) < .35) continue;
    const scale = (b.point.y - a.point.y) / (b.y - a.y);
    const x = ((a.point.x - scale * a.x) + (b.point.x - scale * b.x)) / 2;
    const y = a.point.y - scale * a.y;
    if (scale < .88 || scale > 1.04 || Math.abs(x) > .08 || Math.abs(y) > .08) continue;
    const near = anchors.filter(p => Math.abs(p.point.x - (p.x * scale + x)) < .012
      && Math.abs(p.point.y - (p.y * scale + y)) < .025);
    const models = [{ y, tilt: 0 }];
    // A small camera/print skew leaves opposite edges at different heights.
    // Estimate one tilt for the entire page from anchors on both sides.
    if (near.length >= 5) {
      const meanX = near.reduce((s, p) => s + p.x, 0) / near.length;
      const dy = p => p.point.y - p.y * scale;
      const meanY = near.reduce((s, p) => s + dy(p), 0) / near.length;
      if (near.filter(p => p.x < meanX - .12).length >= 2 && near.filter(p => p.x > meanX + .12).length >= 2) {
        const spread = near.reduce((s, p) => s + (p.x - meanX) ** 2, 0);
        const tilt = near.reduce((s, p) => s + (p.x - meanX) * (dy(p) - meanY), 0) / spread;
        if (Math.abs(tilt) <= .04) models.push({ y: meanY - tilt * meanX, tilt });
      }
    }
    for (const model of models) {
      const residual = p => Math.abs(p.point.y - (p.y * scale + model.y + model.tilt * p.x));
      const inliers = near.filter(p => residual(p) < .008);
      if (inliers.length < 3 || inliers.length < anchors.length * .65) continue;
      const error = inliers.reduce((sum, p) => sum + Math.abs(p.point.x - (p.x * scale + x)) + residual(p), 0);
      if (!best || inliers.length > best.count || (inliers.length === best.count && error < best.error))
        best = { scale, x, ...model, count: inliers.length, error };
    }
  }
  return best;
}

function contains(polygon, x, y) {
  const sides = polygon.map((p, i) => {
    const next = polygon[(i + 1) % polygon.length];
    return (next.x - p.x) * (y - p.y) - (next.y - p.y) * (x - p.x);
  });
  return sides.every(n => n >= 0) || sides.every(n => n <= 0);
}

export function assignPhotoLines(lines, words, { edgeTolerance = .5 } = {}) {
  const assigned = lines.map(line => ({ ...line, wordIndices: [] }));
  words.forEach((word, index) => {
    const box = word.bbox;
    if (!box) return;
    const x = (box.x0 + box.x1) / 2, y = (box.y0 + box.y1) / 2;
    let candidates = assigned.filter(line => contains(line.polygon, x, y));
    // OCR rounds box edges to whole photo pixels; signed polygons project
    // to fractional positions. Allow half a pixel at an unambiguous row edge.
    // Callers using other coordinate units must scale or disable this tolerance.
    if (!candidates.length && edgeTolerance > 0) {
      const near = assigned.filter(line => contains(line.polygon, x, y - edgeTolerance) || contains(line.polygon, x, y + edgeTolerance));
      if (near.length === 1) candidates = near;
    }
    // A narrow field separator can fall just beyond the registered line edge.
    // Assign by geometry only, then compare it with every other character.
    if (!candidates.length && /^[.:,;]$/u.test(word.text)) {
      const margin = Math.min((box.y1 - box.y0) * .25, (box.x1 - box.x0) * 1.5);
      candidates = assigned.filter(line => contains(line.polygon, x - margin, y) || contains(line.polygon, x + margin, y));
    }
    // Overlapping PDF line boxes must not reuse one photographed word twice.
    candidates.sort((a, b) => Math.abs(y - (a.bbox.y0 + a.bbox.y1) / 2)
      - Math.abs(y - (b.bbox.y0 + b.bbox.y1) / 2));
    if (candidates.length > 1) candidates[0].ambiguousAssignment = true;
    candidates[0]?.wordIndices.push(index);
  });
  for (const line of assigned) line.wordIndices.sort((a, b) => words[a].bbox.x0 - words[b].bbox.x0);
  return assigned;
}

function areaInsideLine(polygon, box) {
  // Clip the projected line to the word rectangle. Its axis-aligned bounds
  // alone can greatly overstate coverage on a tilted or perspective page.
  let clipped = polygon;
  for (const [axis, edge, direction] of [["x", box.x0, 1], ["x", box.x1, -1],
    ["y", box.y0, 1], ["y", box.y1, -1]]) {
    const next = [];
    for (let i = 0; i < clipped.length; i++) {
      const a = clipped[i], b = clipped[(i + 1) % clipped.length];
      const insideA = (a[axis] - edge) * direction >= 0;
      const insideB = (b[axis] - edge) * direction >= 0;
      if (insideA) next.push(a);
      if (insideA !== insideB) {
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        next.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    }
    clipped = next;
  }
  return Math.abs(clipped.reduce((area, p, i) => {
    const next = clipped[(i + 1) % clipped.length];
    return area + p.x * next.y - p.y * next.x;
  }, 0)) / 2;
}

function locatedSourceReading(line, words, { width, height }) {
  if (!line.sourceReading || line.ambiguousAssignment || !words.length) return undefined;
  // A center point is enough to assign a word for ordinary comparison, but
  // cannot justify an exception based on a repeated source reading. Require
  // valid observed boxes with at least half their area inside this one line.
  return words.every(({ bbox: b }) => b && [b.x0, b.y0, b.x1, b.y1].every(Number.isFinite)
    && b.x0 >= 0 && b.y0 >= 0 && b.x1 <= width && b.y1 <= height && b.x1 > b.x0 && b.y1 > b.y0
    && areaInsideLine(line.polygon, b) >= (b.x1 - b.x0) * (b.y1 - b.y0) / 2)
    ? line.sourceReading : undefined;
}

export function compareLocatedPhotoText(expected, words, dimensions, lines) {
  if (!lines) return comparePhotoText(expected, words, dimensions);
  // Keep the existing input/resource bounds even when comparison is partitioned.
  boundedPhotoTokens(expected, words);
  const assigned = assignPhotoLines(lines, words), used = new Set(), differences = [], classified = [];
  for (const line of assigned) {
    const indices = line.wordIndices;
    indices.forEach(index => used.add(index));
    const observed = indices.map(index => words[index]);
    const sourceReading = locatedSourceReading(line, observed, dimensions);
    const comparison = comparePhotoText(line.text, observed, dimensions, sourceReading);
    const repeated = sourceReading && observed.map(word => word.text).join(" ").normalize("NFC") === sourceReading.normalize("NFC");
    if (repeated) {
      const ending = comparison.differences.at(-1);
      if (ending?.expected === ":" && !ending.observed && /[\p{L}.]\s*:\s*$/u.test(line.text) &&
          ending.referenceStart === line.text.normalize("NFC").trimEnd().length - 1 &&
          observed.every(w => w.confidence >= OCR_REVIEW_THRESHOLD)) {
        comparison.differences.pop();
      }
      for (const difference of comparison.differences) {
        // Repeating an ambiguous numeral still calls for a visual check of
        // the value. A different reading, even on this line, has no exemption.
        const numeric = /[\p{N}\p{Sc}%]/u.test(difference.expected + difference.observed);
        difference.review = numeric ? "number" : "sourceOcr";
        difference.sourceReading = sourceReading;
      }
    }
    const first = words[indices[0]];
    const weakStart = first?.bbox && first.confidence < OCR_REVIEW_THRESHOLD &&
      Math.abs(first.bbox.x0 - line.bbox.x0) < (line.bbox.y1 - line.bbox.y0) * .25;
    classified.push(...comparison.words.map(word => ({ ...word, sourceIndex: indices[word.sourceIndex] })));
    differences.push(...comparison.differences.map(difference => ({ ...difference,
      wordIndices: difference.wordIndices.map(index => indices[index]),
      ...(!difference.wordIndices.length && !difference.boxes ? { boxes: [line.bbox] } : {}),
      ...(weakStart && !difference.observed && /^\p{L}$/u.test(difference.expected)
        && line.text.startsWith(difference.expected + " ") ? { weakLeadingGlyph: true } : {}),
    })));
  }
  // An expected-region crop is never permission to ignore added text elsewhere.
  const outside = new Map();
  words.forEach((word, index) => {
    if (used.has(index) || !String(word.text || "").trim()) return;
    const key = word.lineId ?? `word-${index}`;
    if (!outside.has(key)) outside.set(key, []);
    outside.get(key).push(index);
  });
  for (const indices of outside.values()) {
    for (const sourceIndex of indices) {
      const word = words[sourceIndex], box = word.bbox;
      const valid = box && Object.values(box).every(Number.isFinite)
        && box.x0 >= 0 && box.y0 >= 0 && box.x1 <= dimensions.width
        && box.y1 <= dimensions.height && box.x1 > box.x0 && box.y1 > box.y0;
      classified.push({ ...word, sourceIndex, agrees: false, bbox: valid ? box : null,
        status: valid && Number.isFinite(word.confidence) && word.confidence >= OCR_REVIEW_THRESHOLD ? "different" : "uncertain" });
    }
    differences.push({ expected: "", observed: indices.map(index => words[index].text).join(" "),
      wordIndices: indices, context: "", outsideSignedLines: true });
  }
  classified.sort((a, b) => a.sourceIndex - b.sourceIndex);
  const uncertainCount = classified.filter(word => word.status === "uncertain").length;
  return { words: classified, differences, uncertainCount, lineAware: true,
    matchedCount: classified.filter(word => word.status === "matched").length,
    differentCount: classified.filter(word => word.status === "different").length,
    status: !classified.length ? "unreadable" : differences.some(d => !d.typography && !d.spacing)
      ? "differences" : uncertainCount ? "uncertain" : "matches" };
}

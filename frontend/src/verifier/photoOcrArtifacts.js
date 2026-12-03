import { OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";
import { indicesInsidePhotoCrop } from "./photoTextLayout.js";

const MAX_REGION_PIXELS = 250000;
const punctuation = word => word.confidence < OCR_REVIEW_THRESHOLD && /^[\p{P}\p{S}]+$/u.test(word.text);
const sameColor = (data, index, color) => data[index + 3] === 255
  && color.every((value, channel) => data[index + channel] === value);
const validBox = box => box && ["x0", "y0", "x1", "y1"].every(key => Number.isFinite(box[key]))
  && box.x1 > box.x0 && box.y1 > box.y0;
const onPage = (box, canvas) => validBox(box) && box.x0 >= 0 && box.y0 >= 0
  && box.x1 <= canvas.width && box.y1 <= canvas.height;

function cropPixels(canvas, box) {
  if (!canvas.getContext || !validBox(box)) return null;
  const x = Math.max(0, Math.floor(box.x0)), y = Math.max(0, Math.floor(box.y0));
  const right = Math.min(canvas.width, Math.ceil(box.x1)), bottom = Math.min(canvas.height, Math.ceil(box.y1));
  const width = right - x, height = bottom - y;
  if (width <= 0 || height <= 0 || width * height > MAX_REGION_PIXELS) return null;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context?.getImageData) return null;
  return { data: context.getImageData(x, y, width, height).data, x, y, width, height };
}

// Find an actual flat fill, without thresholding faint strokes away. This is
// deliberately limited to near-uniform digital regions; textured photographs
// retain the normal OCR/inspection behavior.
function dominantDarkColor(image) {
  const { data, width, height } = image, colors = new Map();
  let largest = 0, color;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255 || Math.max(data[i], data[i + 1], data[i + 2]) > 32) continue;
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    const count = (colors.get(key) || 0) + 1;
    colors.set(key, count);
    if (count > largest) { largest = count; color = [data[i], data[i + 1], data[i + 2]]; }
  }
  return largest >= width * height * .8 ? color : null;
}

// A page reader can call a wide black banner "~~" and assign it a box that
// clips the real white lettering. That box blocks an ordinary line retry.
// Follow the connected fill to its actual bounds and reread ALL original
// pixels there. No signed wording determines the crop or the reading.
export function solidFillRetries(canvas, words, maxPixels = MAX_REGION_PIXELS * 2) {
  const candidates = [];
  let attempts = 0, inspected = 0;
  for (const word of words) {
    const b = word.bbox;
    if (attempts === 2 || inspected >= maxPixels) break;
    if (!punctuation(word) || !b || b.x1 - b.x0 < 4 * (b.y1 - b.y0)) continue;
    if (candidates.some(c => b.x0 >= c.bbox.x0 && b.x1 <= c.bbox.x1 && b.y0 >= c.bbox.y0 && b.y1 <= c.bbox.y1)) continue;
    attempts++;
    const sampleArea = (Math.ceil(b.x1) - Math.floor(b.x0)) * (Math.ceil(b.y1) - Math.floor(b.y0));
    if (sampleArea > maxPixels - inspected) break;
    const sample = cropPixels(canvas, b), color = sample && dominantDarkColor(sample);
    inspected += sample ? sample.width * sample.height : 0;
    if (!color) continue;
    const h = b.y1 - b.y0;
    const regionArea = canvas.width * (Math.min(canvas.height, Math.ceil(b.y1 + h)) - Math.max(0, Math.floor(b.y0 - h)));
    if (regionArea > maxPixels - inspected) break;
    const region = cropPixels(canvas, { x0: 0, x1: canvas.width, y0: b.y0 - h, y1: b.y1 + h });
    if (!region) continue;
    inspected += region.width * region.height;
    const { data, width, height } = region;
    const visited = new Uint8Array(width * height), queue = new Uint32Array(width * height);
    let seed = -1;
    for (let y = sample.y; y < sample.y + sample.height && seed < 0; y++) {
      for (let x = sample.x; x < sample.x + sample.width; x++) {
        const at = (y - region.y) * width + x;
        if (sameColor(data, at * 4, color)) { seed = at; break; }
      }
    }
    if (seed < 0) continue;
    let head = 0, tail = 1, left = width, top = height, right = 0, bottom = 0;
    queue[0] = seed; visited[seed] = 1;
    const visit = index => {
      if (!visited[index] && sameColor(data, index * 4, color)) { visited[index] = 1; queue[tail++] = index; }
    };
    while (head < tail) {
      const index = queue[head++], x = index % width, y = Math.floor(index / width);
      left = Math.min(left, x); right = Math.max(right, x + 1);
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
      if (x) visit(index - 1);
      if (x + 1 < width) visit(index + 1);
      if (y) visit(index - width);
      if (y + 1 < height) visit(index + width);
    }
    if (left === 0 || right === width || top === 0 || bottom === height
      || tail < (right - left) * (bottom - top) * .8 || right - left < 4 * (bottom - top)) continue;
    const pad = Math.max(4, (bottom - top) * .15);
    const bbox = { x0: Math.max(0, Math.floor(left - pad)), x1: Math.min(canvas.width, Math.ceil(right + pad)),
      y0: Math.max(0, Math.floor(region.y + top - pad)), y1: Math.min(canvas.height, Math.ceil(region.y + bottom + pad)) };
    const indices = indicesInsidePhotoCrop(words, bbox);
    if (!indices?.length || !indices.includes(words.indexOf(word))) continue;
    candidates.push({ bbox, indices, priority: 2, signedLine: false,
      solidFill: { x0: left, x1: right, y0: region.y + top, y1: region.y + bottom } });
  }
  return candidates;
}

// Replacements are applied to the same original word array. A broader crop
// and a narrower fill crop must never both remove the same source indices:
// otherwise their insertions could overwrite one another and lose extra ink.
export function mergeArtifactRetries(planned, fills, limit) {
  const overlaps = (a, b) => a.bbox.x0 < b.bbox.x1 && a.bbox.x1 > b.bbox.x0
    && a.bbox.y0 < b.bbox.y1 && a.bbox.y1 > b.bbox.y0;
  const selectedFills = [];
  for (const fill of fills) if (!selectedFills.some(other => overlaps(fill, other)
    || fill.indices.some(index => other.indices.includes(index)))) selectedFills.push(fill);
  const candidates = [...selectedFills, ...planned.filter(candidate => !selectedFills.some(fill => overlaps(candidate, fill)
    || candidate.indices.some(index => fill.indices.includes(index))))].sort((a, b) => a.priority - b.priority);
  const used = new Set();
  return candidates.filter(candidate => {
    if (candidate.indices.some(index => used.has(index))) return false;
    candidate.indices.forEach(index => used.add(index));
    return true;
  }).slice(0, limit);
}

// Inversion preserves every color difference, including faint foreground.
// Apply it only to the measured solid rectangle, leaving surrounding paper
// and any extra lettering in the crop untouched. The retained page is never
// edited; this is an independent OCR input with a reversible pixel mapping.
export function invertSolidFill(image, crop, fill) {
  const sx = image.width / (crop.x1 - crop.x0), sy = image.height / (crop.y1 - crop.y0);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const px = crop.x0 + (x + .5) / sx, py = crop.y0 + (y + .5) / sy;
    if (px < fill.x0 || px >= fill.x1 || py < fill.y0 || py >= fill.y1) continue;
    const offset = (y * image.width + x) * 4;
    for (let channel = 0; channel < 3; channel++) image.data[offset + channel] = 255 - image.data[offset + channel];
  }
  return image;
}

// An absent OCR fragment is resolved only if the independent closer reading
// accounts for EVERY nonuniform pixel. A real minus, punctuation stroke or
// faint addition anywhere outside those actual word boxes prevents removal.
// Confidence alone, an empty reread, or agreement with the seal cannot do so.
export function uniformPunctuationArtifacts(canvas, before, after,
  budget = { remainingPixels: MAX_REGION_PIXELS, remainingAttempts: 2 }) {
  if (!after.length || after.length > 120 || after.some(word => !(word.confidence >= OCR_REVIEW_THRESHOLD) || !onPage(word.bbox, canvas))) return [];
  return before.filter(word => {
    if (!punctuation(word)) return false;
    if (!(budget.remainingAttempts > 0) || !(budget.remainingPixels > 0)) return false;
    budget.remainingAttempts--;
    const b = word.bbox;
    if (!onPage(b, canvas) || (Math.ceil(b.x1) - Math.floor(b.x0)) * (Math.ceil(b.y1) - Math.floor(b.y0)) > budget.remainingPixels) return false;
    const image = cropPixels(canvas, word.bbox), color = image && dominantDarkColor(image);
    budget.remainingPixels -= image ? image.width * image.height : 0;
    if (!color) return false;
    const insideReading = (x, y) => after.some(({ bbox: b }) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1);
    const glyphFringe = (x, y, offset) => {
      const value = image.data[offset];
      // OCR bounds round inward through antialiasing. Attribute at most one
      // dim grayscale edge pixel to a directly adjacent bright glyph already
      // inside a confidently read box; never expand a blanket exclusion band.
      if (color.some(value => value !== 0) || value > 127 ||
        image.data[offset + 1] !== value || image.data[offset + 2] !== value || image.data[offset + 3] !== 255) return false;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= image.width || ny >= image.height ||
          !insideReading(image.x + nx + .5, image.y + ny + .5)) continue;
        const at = (ny * image.width + nx) * 4;
        if (image.data[at] >= Math.max(128, value * 2) && image.data[at] === image.data[at + 1]
          && image.data[at] === image.data[at + 2] && image.data[at + 3] === 255) return true;
      }
      return false;
    };
    let examined = 0;
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const px = image.x + x + .5, py = image.y + y + .5;
      if (insideReading(px, py)) continue;
      examined++;
      const at = (y * image.width + x) * 4;
      if (!sameColor(image.data, at, color) && !glyphFringe(x, y, at)) return false;
    }
    return examined >= image.width * image.height * .5;
  });
}

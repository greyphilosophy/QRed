// Recover page-filling QRed watermarks by the PAPER coordinate system.
// No PDF layout, private key, source content or off-device service is used.
// The legacy finder-based QR decoder remains an independent fallback.
import jsQR from "jsqr";
import { bytePayloadFromCodewords, qredPayloadFromScanResult } from "./qrPayload.js";
import { isChromaticForeground } from "./watermarkFilter.js";
import { readErasedQrMatrix } from "./qrErasureRecovery.js";
import { recoverRefinedQrRegion } from "./pageAlignedRecovery.js";
import { estimatePaperColor, paperColorChannel, photoLuminance } from "./paperColor.js";
import { previewForPaperEdges } from "./paperGeometryPreview.js";
import { encodedVersion } from "./qrLowLevel.js";

// Keep the generous default unless the original page already prints closer
// to an edge. Two physical profiles keep photo recovery bounded and allow
// old 0.75-inch documents to coexist with content-aware 0.5-inch layouts.
export const DEFAULT_WATERMARK_MARGIN_POINTS = 54;
export const MIN_WATERMARK_MARGIN_POINTS = 36;
const LEGACY_PAPER_INSET = 0.03;
export const LETTER_PAGE_SIZE = Object.freeze({ width: 612, height: 792 });
// Printed documents do not carry metadata revealing the original paper size.
// A verifier therefore tries plausible physical page formats and accepts only
// an exact, cryptographically verified seal (not a guessed placement).
const PHOTO_PAGE_FORMATS = [
  LETTER_PAGE_SIZE,
  { width: 595.28, height: 841.89 }, // A4
  { width: 841.89, height: 1190.55 }, // A3
  { width: 612, height: 1008 },       // US Legal
  { width: 792, height: 1224 },       // US Tabloid/Ledger
].flatMap(size => [size, { width: size.height, height: size.width }]);
// Allow current 12–48 MP phone stills without duplicating their full raster.
// Only the page-edge detector uses a small preview. QR module evidence is
// ALWAYS sampled from the original full-resolution pixels.
const MAX_PHOTO_PIXELS = 80_000_000;
const MODULE_RENDER_PIXELS = 4;
const FINDER_LOCATIONS = ["topRight", "bottomLeft"];

// Margins refer to the ORIGINAL PDF page in points, not the photographed
// pixels. In particular, 54pt must NOT become "3%" on every paper size.
// Legacy 3%-inset documents stay readable through an explicit scan fallback.
export function pageWatermarkRegions(count, pageSize = LETTER_PAGE_SIZE,
  { legacy = false, marginPoints = DEFAULT_WATERMARK_MARGIN_POINTS } = {}) {
  const { width, height } = pageSize ?? {};
  if (![DEFAULT_WATERMARK_MARGIN_POINTS, MIN_WATERMARK_MARGIN_POINTS].includes(marginPoints)) {
    throw new Error("Unsupported watermark margin profile.");
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) ||
      width <= marginPoints * 2 || height <= marginPoints * 2) {
    throw new Error("Page is too small for watermark margins.");
  }
  const marginX = legacy ? LEGACY_PAPER_INSET : marginPoints / width;
  const marginY = legacy ? LEGACY_PAPER_INSET : marginPoints / height;
  const innerWidth = 1 - marginX * 2, innerHeight = 1 - marginY * 2;
  if (count === 1) {
    return [{ x: marginX, y: marginY, width: innerWidth, height: innerHeight }];
  }
  if (count !== 4) throw new Error("Page-aligned watermarks use one or four QR symbols.");
  const halfWidth = innerWidth / 2, halfHeight = innerHeight / 2;
  return Array.from({ length: 4 }, (_, i) => ({
    x: marginX + (i % 2) * halfWidth,
    y: marginY + Math.floor(i / 2) * halfHeight,
    width: halfWidth,
    height: halfHeight,
  }));
}

function photoPageSizes(image, quad) {
  if (image.bounds) return [image.bounds];
  const [tl, tr, br, bl] = quad;
  const measured = (distance(tl, tr) + distance(bl, br)) /
    Math.max(1, distance(tl, bl) + distance(tr, br));
  // Approximate image aspect ratio is only a RANKING clue because camera
  // perspective, curl and skew change the observed edge lengths. A4 and A3
  // require separate trials despite having the same aspect ratio.
  const ranked = PHOTO_PAGE_FORMATS
    .map(size => ({ size, deviation: Math.abs(size.width / size.height - measured) }))
    .sort((a, b) => a.deviation - b.deviation);
  return ranked.filter(({ deviation }, i) => i === 0 || deviation <= 0.15)
    .slice(0, 4).map(({ size }) => size);
}

function fit(values) {
  if (values.length < 12) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of values) {
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const n = values.length, denominator = n * sxx - sx * sx;
  if (!denominator) return null;
  const slope = (n * sxy - sx * sy) / denominator;
  return { slope, offset: (sy - slope * sx) / n };
}

function intersect(vertical, horizontal) {
  const denominator = 1 - vertical.slope * horizontal.slope;
  if (Math.abs(denominator) < 0.05) return null;
  const x = (vertical.offset + vertical.slope * horizontal.offset) / denominator;
  return { x, y: horizontal.offset + horizontal.slope * x };
}

function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }


function locatePaperAtResolution(image, shouldContinue = () => true) {
  const { data, width, height } = image;
  const channelAt = (offset, channel) => paperColorChannel(data, offset, channel, image.paperColor);
  const at = (x, y) => photoLuminance(image, (y * width + x) * 4);
  const bg = [at(0, 0), at(width - 1, 0), at(0, height - 1), at(width - 1, height - 1)]
    .sort((a, b) => a - b)[1];
  // The center of the sheet may contain text. Sample several center-area
  // points; the high percentile estimates the unprinted paper.
  const middle = [];
  for (const v of [0.30, 0.40, 0.50, 0.60, 0.70])
    for (const u of [0.3, 0.4, 0.5, 0.6, 0.7])
      middle.push(at(Math.round(u * (width - 1)), Math.round(v * (height - 1))));
  middle.sort((a, b) => a - b);
  const paper = middle[Math.floor(middle.length * 0.8)];
  const contrast = paper - bg;
  // On a light desk, the sheet's brightness can differ by only ~10 levels.
  // A large fixed 45-level threshold rejects those pages unnecessarily.
  // The blank outer margin provides a continuous edge even where printed
  // glyphs obscure the interior. Do not invent an edge when no distinguishable
  // border exists; old finder-based scanning remains the fallback.
  const cornerOffsets = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]];
  // A patterned table can have two almost-black corners. Averaging their
  // colours with the bright pattern hides its chroma and mistakes that
  // pattern for paper. Require chromatic evidence from two corners instead.
  const cornerChroma = cornerOffsets.map(([x, y]) => {
    const offset = (y * width + x) * 4;
    const rgb = [0, 1, 2].map(channel => channelAt(offset, channel));
    return Math.max(...rgb) - Math.min(...rgb);
  }).sort((a, b) => a - b);
  const deskChroma = cornerChroma[2];
  const cornerSaturation = cornerOffsets.map(([x, y]) => {
    const offset = (y * width + x) * 4;
    const rgb = [0, 1, 2].map(channel => channelAt(offset, channel));
    return (Math.max(...rgb) - Math.min(...rgb)) / Math.max(1, at(x, y));
  }).sort((a, b) => a - b);
  // Keep a pale blue desk distinct from white paper, while allowing a mild
  // cast along paper edges against a deeply coloured patterned background.
  const chromaRatio = Math.min(0.12, cornerSaturation[2] * 0.45);
  const paperChroma = [];
  for (const v of [0.3, 0.4, 0.5, 0.6, 0.7]) {
    for (const u of [0.3, 0.4, 0.5, 0.6, 0.7]) {
      const x = Math.round(u * (width - 1)), y = Math.round(v * (height - 1));
      const index = (y * width + x) * 4;
      const r = channelAt(index, 0), g = channelAt(index, 1), b = channelAt(index, 2);
      paperChroma.push(Math.max(r, g, b) - Math.min(r, g, b));
    }
  }
  paperChroma.sort((a, b) => a - b);
  // A printed gray QR on white paper is nearly neutral even beneath shadow,
  // while a purple or brightly patterned tabletop remains chromatic.
  // Don't require paper to exceed 218: real photos often expose white as ~190.
  const useChroma = deskChroma >= 12 && paperChroma[Math.floor(paperChroma.length / 2)] < deskChroma * 0.55;
  if (Math.abs(contrast) < 8 && !useChroma) return null;
  const forward = contrast >= 0;
  const threshold = Math.abs(contrast) >= 45
    ? (paper + bg) / 2
    : bg + (forward ? 1 : -1) * Math.max(2.5, 0.23 * Math.abs(contrast));
  const bright = (x, y) => {
    const value = at(x, y);
    if (useChroma) {
      const start = (y * width + x) * 4;
      const r = channelAt(start, 0), g = channelAt(start, 1), b = channelAt(start, 2);
      return value > Math.max(45, bg * 0.42) &&
        Math.max(r, g, b) - Math.min(r, g, b) < Math.max(7, value * chromaRatio);
    }
    return forward ? value >= threshold : value <= threshold;
  };
  const rowStep = Math.max(2, Math.round(height / 280));
  const colStep = Math.max(2, Math.round(width / 280));
  // The frame height limits the width of an upright sheet in a wide camera
  // feed. Even a Letter page filling 92% of a 16:9 frame's height is under
  // 40% of its width. Use the shorter dimension for the horizontal evidence.
  const widthForEdges = Math.min(width, height);
  const left = [], right = [], top = [], bottom = [];
  const brightRunX = (x, y, direction) => {
    const end = x + 3 * direction;
    return end >= 0 && end < width &&
      bright(x, y) && bright(x + direction, y) &&
      bright(x + 2 * direction, y) && bright(end, y);
  };
  const brightRunY = (x, y, direction) => {
    const end = y + 3 * direction;
    return end >= 0 && end < height &&
      bright(x, y) && bright(x, y + direction) &&
      bright(x, y + 2 * direction) && bright(x, end);
  };
  for (let y = 0; y < height; y += rowStep) {
    if (!shouldContinue()) return null;
    let lo = -1, hi = -1;
    for (let x = 0; x < width - 3; x++) if (brightRunX(x, y, 1)) { lo = x; break; }
    if (lo < 0) continue;
    for (let x = width - 1; x >= 3; x--) if (brightRunX(x, y, -1)) { hi = x; break; }
    if (hi - lo < widthForEdges * 0.40) continue;
    left.push([y, lo]);
    right.push([y, hi]);
  }
  for (let x = 0; x < width; x += colStep) {
    if (!shouldContinue()) return null;
    let lo = -1, hi = -1;
    for (let y = 0; y < height - 3; y++) if (brightRunY(x, y, 1)) { lo = y; break; }
    if (lo < 0) continue;
    for (let y = height - 1; y >= 3; y--) if (brightRunY(x, y, -1)) { hi = y; break; }
    if (hi - lo < height * 0.40) continue;
    top.push([x, lo]);
    bottom.push([x, hi]);
  }
  // Exclude the short oblique row/column intersections near the corners.
  function central(points) {
    const ordered = points.sort((a, b) => a[0] - b[0]);
    return ordered.slice(Math.floor(ordered.length * 0.12), Math.ceil(ordered.length * 0.88));
  }
  const edges = [left, right, top, bottom].map(p => fit(central(p)));
  if (edges.some(edge => !edge)) return null;
  const [l, r, t, b] = edges;
  const quad = [intersect(l, t), intersect(r, t), intersect(r, b), intersect(l, b)];
  if (quad.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      p.x < -width * 0.03 || p.x > width * 1.03 ||
      p.y < -height * 0.03 || p.y > height * 1.03)) return null;
  const [tl, tr, br, bl] = quad;
  const pageWidth = (distance(tl, tr) + distance(bl, br)) / 2;
  const pageHeight = (distance(tl, bl) + distance(tr, br)) / 2;
  if (pageWidth < widthForEdges * 0.35 || pageHeight < height * 0.35 ||
      pageWidth > width * 1.15 || pageHeight > height * 1.15) return null;
  return quad;
}

export function locatePaper(image, { nativeResolution = false, shouldContinue = () => true } = {}) {
  if (!shouldContinue()) return null;
  const { width, height } = image;
  if (image.bounds && Number.isFinite(image.scale)) {
    // PDF renderers already supply a known visible page crop; this is only a
    // raster-coordinate mapping, not metadata passed to the photo verifier.
    return [{ x: 0, y: 0 }, { x: width - 1, y: 0 },
      { x: width - 1, y: height - 1 }, { x: 0, y: height - 1 }];
  }
  const preview = nativeResolution ? image : previewForPaperEdges(image);
  const corners = locatePaperAtResolution(preview, shouldContinue);
  if (!corners) return null;
  if (preview === image) return corners;
  const factorX = width / preview.width, factorY = height / preview.height;
  return corners.map(({ x, y }) => ({
    x: (x + 0.5) * factorX - 0.5,
    y: (y + 0.5) * factorY - 0.5,
  }));
}

// Unit-square-to-quadrilateral projective transform; correcting by the
// physical 8.5/11 ratio alone would not remove camera perspective distortion.
export function pageHomography([tl, tr, br, bl]) {
  const dx3 = tl.x - tr.x + br.x - bl.x;
  const dy3 = tl.y - tr.y + br.y - bl.y;
  const dx1 = tr.x - br.x, dx2 = bl.x - br.x;
  const dy1 = tr.y - br.y, dy2 = bl.y - br.y;
  const denominator = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(denominator) < 1e-6) return null;
  const g = (dx3 * dy2 - dx2 * dy3) / denominator;
  const h = (dx1 * dy3 - dx3 * dy1) / denominator;
  const a = tr.x - tl.x + g * tr.x, b = bl.x - tl.x + h * bl.x;
  const d = tr.y - tl.y + g * tr.y, e = bl.y - tl.y + h * bl.y;
  return (u, v) => {
    const scale = 1 / (g * u + h * v + 1);
    return { x: (a * u + b * v + tl.x) * scale,
      y: (d * u + e * v + tl.y) * scale };
  };
}

function scalePageMapping(mapping, scale) {
  return scale === 1 ? mapping :
    (u, v) => mapping(.5 + (u - .5) * scale, .5 + (v - .5) * scale);
}

// Find the locally illuminated *paper*, not an absolute RGB white value.
// A printed sheet can be 130 gray in shadow and 220 gray under bright light.
// Twenty-five samples within each of 32x32 page-coordinate tiles estimate
// the exposed paper signal, rejecting colored glyphs. This is computed only
// once per page-aligned scan, even for a four-quadrant watermark.
function paperBrightnessMap(image, mapping) {
  const count = 32, values = new Float32Array(count * count);
  for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) {
    let best = 0;
    for (let sy = 0; sy < 5; sy++) for (let sx = 0; sx < 5; sx++) {
      const u = (col + (sx + 0.5) / 5) / count;
      const v = (row + (sy + 0.5) / 5) / count;
      const point = mapping(u, v), x = Math.round(point.x), y = Math.round(point.y);
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      const index = (y * image.width + x) * 4;
      if (isChromaticForeground(image.data, index, image.paperColor)) continue;
      const gray = photoLuminance(image, index);
      if (gray > best) best = gray;
    }
    values[row * count + col] = best;
  }
  // A solid graphic can hide every paper probe in a tile. Its near-black
  // value is not a paper measurement: interpolating it into nearby exposed
  // cells would turn pale QR ink into apparent white paper. Estimate only
  // those covered tiles from nearby visible paper, keeping the original
  // observations separate so one estimate cannot propagate across a page.
  const measured = values.slice();
  let coveredTiles = 0;
  for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) {
    const neighbors = [];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x = col + dx, y = row + dy;
      if ((dx || dy) && x >= 0 && y >= 0 && x < count && y < count)
        neighbors.push({ value: measured[y * count + x], weight: 1 / (dx * dx + dy * dy) });
    }
    const brightest = Math.max(...neighbors.map(p => p.value));
    if (measured[row * count + col] >= brightest * .56) continue;
    let total = 0, weight = 0;
    for (const sample of neighbors) if (sample.value >= brightest * .8) {
      total += sample.value * sample.weight; weight += sample.weight;
    }
    if (weight) { values[row * count + col] = total / weight; coveredTiles++; }
  }
  const paperAt = (u, v) => {
    const xx = Math.max(0, Math.min(count - 1.001, u * count - 0.5));
    const yy = Math.max(0, Math.min(count - 1.001, v * count - 0.5));
    const x = Math.floor(xx), y = Math.floor(yy), fx = xx - x, fy = yy - y;
    const a = values[y * count + x], b = values[y * count + Math.min(count - 1, x + 1)];
    const c = values[Math.min(count - 1, y + 1) * count + x];
    const d = values[Math.min(count - 1, y + 1) * count + Math.min(count - 1, x + 1)];
    return Math.max(35, (a * (1 - fx) + b * fx) * (1 - fy) +
      (c * (1 - fx) + d * fx) * fy);
  };
  paperAt.coveredTiles = coveredTiles;
  return paperAt;
}

function observe(image, mapping, region, size, row, col, ox = 0.5, oy = 0.5) {
  const u = region.x + region.width * (col + ox) / size;
  const v = region.y + region.height * (row + oy) / size;
  const { x, y } = mapping(u, v);
  const sx = Math.round(x), sy = Math.round(y);
  if (sx < 0 || sx >= image.width || sy < 0 || sy >= image.height) return null;
  const index = (sy * image.width + sx) * 4;
  if (isChromaticForeground(image.data, index, image.paperColor)) return null;
  const gray = photoLuminance(image, index);
  const paper = image.paperAt ? image.paperAt(u, v) : 255;
  // Dark text is missing evidence, but a gray watermark under a shadow
  // must never be discarded solely because its absolute luminance is <175.
  if (gray < paper * 0.56) return null;
  return Math.min(255, 255 * gray / paper);
}

function finderIsDark(row, col) {
  return row === 0 || row === 6 || col === 0 || col === 6 ||
    (row >= 2 && row <= 4 && col >= 2 && col <= 4);
}

// Calibrate to the actual local gray levels in printed QR finder cells.
// A phone may expose white paper as gray 180–240, and a pale module only
// 8–20 units darker. Fixed thresholds cannot handle that range.
function finderContrast(image, mapping, region, size) {
  const dark = [], light = [];
  for (const pattern of FINDER_LOCATIONS) {
    const rowOffset = pattern === "bottomLeft" ? size - 7 : 0;
    const colOffset = pattern === "topRight" ? size - 7 : 0;
    for (let row = 0; row < 7; row++) for (let col = 0; col < 7; col++) {
      const gray = observe(image, mapping, region, size, rowOffset + row, colOffset + col);
      if (gray === null) continue;
      (finderIsDark(row, col) ? dark : light).push(gray);
    }
  }
  if (dark.length < 12 || light.length < 12) return null;
  const median = values => {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  };
  const black = median(dark), white = median(light);
  if (white - black < 4) return null;
  return { threshold: (black + white) / 2, gap: white - black };
}

function scoreVersion(image, mapping, region, version) {
  const size = 17 + 4 * version;
  const contrast = finderContrast(image, mapping, region, size);
  if (!contrast) return 0;
  const threshold = contrast.threshold;
  let matches = 0, observed = 0;
  for (const pattern of FINDER_LOCATIONS) {
    const rowOffset = pattern === "bottomLeft" ? size - 7 : 0;
    const colOffset = pattern === "topRight" ? size - 7 : 0;
    for (let row = 0; row < 7; row++) for (let col = 0; col < 7; col++) {
      const gray = observe(image, mapping, region, size, rowOffset + row, colOffset + col);
      if (gray === null || Math.abs(gray - threshold) < 1) continue;
      matches += Number((gray < threshold) === finderIsDark(row, col));
      observed++;
    }
  }
  if (observed < 36) return 0;
  // Finder geometry alone is ambiguous for dense v35–v40 symbols because
  // several nearby versions produce almost identical endpoint patterns.
  // Timing stripes provide a version-specific interior pitch reference.
  let timingHits = 0, timingSeen = 0;
  for (let position = 11; position < size - 11; position += 2) {
    for (const [row, col] of [[6, position], [position, 6]]) {
      const gray = observe(image, mapping, region, size, row, col);
      if (gray === null || Math.abs(gray - threshold) < 1) continue;
      timingHits += Number((gray < threshold) === (position % 2 === 0));
      timingSeen++;
    }
  }
  const finderScore = matches / observed;
  const timingScore = timingSeen >= 14 ? timingHits / timingSeen : finderScore;
  return finderScore * 0.58 + timingScore * 0.42;
}

function versionPatternMatches(image, mapping, region, version) {
  if (version < 7) return false;
  const size = 17 + 4 * version;
  const contrast = finderContrast(image, mapping, region, size);
  if (!contrast) return false;
  const encoded = encodedVersion(version), errors = [0, 0];
  for (let i = 0; i < 18; i++) {
    const row = Math.floor(i / 3), col = size - 11 + i % 3;
    for (let copy = 0; copy < 2; copy++) {
      const gray = observe(image, mapping, region, size, copy ? col : row, copy ? row : col);
      // Missing/ambiguous pixels spend the same allowance as an error;
      // covered fields cannot promote an otherwise unsupported version.
      if (gray === null || Math.abs(gray - contrast.threshold) < 1 ||
          (gray < contrast.threshold) !== Boolean((encoded >>> i) & 1)) errors[copy]++;
    }
  }
  return Math.min(...errors) <= 3;
}

export function chooseVersions(image, mapping, region, shouldContinue = () => true) {
  const candidates = [];
  for (let version = 1; version <= 40; version++) {
    if (!shouldContinue()) break;
    const score = scoreVersion(image, mapping, region, version);
    // Slight camera roll can move coarse finder/timing samples across ink
    // edges and favor a neighboring size. Let either public BCH version
    // field support the ranking BEFORE the bounded alignment retries. This
    // is a positive hint only: obscured fields retain the existing fallback.
    if (score > 0.58) candidates.push({ version,
      score: score + (versionPatternMatches(image, mapping, region, version) ? 0.2 : 0) });
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 5);
}

function forceFinder(matrix, size, x0, y0) {
  // Finder pattern (7x7) plus its one-module white separator.
  for (let row = -1; row <= 7; row++) for (let col = -1; col <= 7; col++) {
    const x = x0 + col, y = y0 + row;
    if (x < 0 || y < 0 || x >= size || y >= size) continue;
    matrix[y * size + x] = row >= 0 && row < 7 && col >= 0 && col < 7
      && finderIsDark(row, col) ? 1 : 0;
  }
}

function restoreStructure(matrix, size) {
  forceFinder(matrix, size, 0, 0);
  forceFinder(matrix, size, size - 7, 0);
  forceFinder(matrix, size, 0, size - 7);
  // The public QR structure is not secret data. Restoring timing samples
  // prevents opaque text through them from defeating alignment.
  for (let position = 8; position < size - 8; position++) {
    matrix[6 * size + position] = position % 2 === 0 ? 1 : 0;
    matrix[position * size + 6] = position % 2 === 0 ? 1 : 0;
  }
}

function sampledMatrix(image, mapping, region, version, shouldContinue) {
  const size = 17 + 4 * version;
  const bits = new Uint8Array(size * size), unknown = new Uint8Array(bits.length);
  const confidence = new Uint8Array(bits.length);
  const contrast = finderContrast(image, mapping, region, size);
  const threshold = contrast?.threshold ?? 237;
  const band = contrast ? Math.max(1.5, Math.min(6, contrast.gap * 0.12)) : 3;
  // Antialiased foreground can be lighter than the broad dark-text cutoff
  // while still much darker than this watermark's measured finder ink.
  // Treat it as missing evidence, with room for print/photographic noise.
  // Both the finder ink and observations are normalized to local paper.
  const inkFloor = contrast ? threshold - contrast.gap / 2 - 2 * band : 0;
  const offsets = [0.20, 0.5, 0.80];
  for (let row = 0; row < size; row++) {
    if (!shouldContinue()) return null;
    for (let col = 0; col < size; col++) {
      let pale = 0, paper = 0;
      for (const oy of offsets) for (const ox of offsets) {
        const gray = observe(image, mapping, region, size, row, col, ox, oy);
        if (gray === null || gray < inkFloor) continue;
        if (gray <= threshold - band) pale++;
        else if (gray >= threshold + band) paper++;
      }
      const index = row * size + col;
      bits[index] = pale > paper ? 1 : 0;
      // If text covers the entire module, guessing white turns an erasure
      // (known location) into a more expensive unknown-position byte error.
      // Flag for the RS erasure decoder instead.
      // Even one foreground-covered observation means the corresponding
      // module has missing bit evidence. Mark it for GF(2) parity recovery
      // (which spends only one bit of redundancy, not an entire codeword).
      // The fallback byte-erasure path ranks how much evidence is missing.
      if (pale + paper < 9 || Math.abs(pale - paper) < 2) {
        unknown[index] = 1;
        confidence[index] = Math.max(1, 9 - (pale + paper));
      }
    }
  }
  restoreStructure(bits, size);
  return { bits, size, unknown, confidence };
}

function rasterForDecoder({ bits, size }) {
  const tile = MODULE_RENDER_PIXELS, width = (size + 8) * tile;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    if (!bits[row * size + col]) continue;
    for (let y = (row + 4) * tile; y < (row + 5) * tile; y++) {
      const offset = (y * width + (col + 4) * tile) * 4;
      data.fill(0, offset, offset + tile * 4);
      for (let x = 3; x < tile * 4; x += 4) data[offset + x] = 255;
    }
  }
  return { data, width };
}

function scannedGeometry(mapping, region, size) {
  const at = (row, col) => mapping(
    region.x + region.width * col / size,
    region.y + region.height * row / size,
  );
  return {
    topLeftCorner: at(0, 0), topRightCorner: at(0, size),
    bottomLeftCorner: at(size, 0), bottomRightCorner: at(size, size),
    topLeftFinderPattern: at(3.5, 3.5),
    topRightFinderPattern: at(3.5, size - 3.5),
    bottomLeftFinderPattern: at(size - 3.5, 3.5),
  };
}

function decodeRegion(image, mapping, region, versions, budget) {
  for (const { version } of versions) {
    if (budget.remaining <= 0 || !budget.shouldContinue()) break;
    budget.remaining--;
    const sampled = sampledMatrix(image, mapping, region, version, budget.shouldContinue);
    if (!sampled) break;
    const { bits, size, unknown, confidence } = sampled;
    const raster = rasterForDecoder({ bits, size });
    const ordinary = jsQR(raster.data, raster.width, raster.width,
      { inversionAttempts: "dontInvert", shouldContinue: budget.shouldContinue });
    if (ordinary?.version === version) {
      const seal = qredPayloadFromScanResult(ordinary);
      if (seal && budget.acceptPayload(seal)) return { seal, code: { ...ordinary,
        location: scannedGeometry(mapping, region, size), pageAligned: true } };
    }
    // Only the exact same QR parity blocks and corrected byte payload can
    // pass this recovery. Erasures come from photographed opaque foreground,
    // never from a saved PDF's text, layout or claimed content.
    if (!budget.shouldContinue()) break;
    if (!unknown.some(Boolean)) continue;
    // Match the photo reader's mixed error/erasure correction before the
    // legacy ranked-byte fallback can return a different QR codeword. Broad
    // graphics can consume most parity while leaving a few blurred glyph
    // edges misread; rank missing bits only after measured recovery fails.
    const recoveries = [
      () => readErasedQrMatrix(bits, unknown, version, confidence,
        { allowSingleBitError: true, allowRankedErasures: false, shouldContinue: budget.shouldContinue }),
      () => image.paperAt?.coveredTiles && readErasedQrMatrix(bits, unknown, version, confidence, {
        bitReliability: Float32Array.from(confidence, missing => 9 - missing),
        rankedOutliers: true, shouldContinue: budget.shouldContinue,
      }),
      () => readErasedQrMatrix(bits, unknown, version, confidence, { shouldContinue: budget.shouldContinue }),
    ];
    for (const recover of recoveries) {
      if (!budget.shouldContinue()) break;
      const recovered = recover();
      if (!recovered) continue;
      const code = { data: "", version, binaryData: bytePayloadFromCodewords(recovered.dataCodewords, version),
        location: scannedGeometry(mapping, region, size), pageAligned: true, erasureAware: true };
      const seal = qredPayloadFromScanResult(code);
      if (seal && budget.acceptPayload(seal)) return { seal, code };
      // A previously examined optical candidate must not mask a different
      // parity recovery on this same grid. The shared clock still bounds all
      // three established methods; no signed wording guides their readings.
    }
  }
  return null;
}

function refinementVersions(coarse, seededVersion = null, quadrants = false) {
  const versions = [];
  const add = version => {
    if (version >= 7 && version <= 40 && !versions.includes(version)) versions.push(version);
  };
  if (seededVersion) for (const d of [0, -1, 1, -2, 2]) add(seededVersion + d);
  for (const { version } of coarse)
    for (const d of [0, -1, 1, -2, 2]) add(version + d);
  if (quadrants) for (const version of [27, 26, 28, 25, 29, 24, 30, 23, 31, 22, 32]) add(version);
  return versions;
}

function refinementScore(versions) {
  return versions.find(item => item.version >= 7)?.score ?? 0;
}

export function refineSingles(image, singles, shouldContinue = () => true, acceptPayload = () => true) {
  let budget = 16;
  // Nearby orientation/format scores are not reliable enough to let one
  // hypothesis spend every retry on neighboring versions. Give the four
  // strongest viable hypotheses their first version before widening each.
  const candidates = singles.map(single => ({ ...single,
    candidates: refinementVersions(single.versions).slice(0, 8) }))
    .filter(single => single.candidates.length).slice(0, 4);
  for (let rank = 0; rank < 8 && budget > 0; rank++) {
    for (const { mapping, fullMapping, region, candidates: versions } of candidates) {
      const version = versions[rank];
      if (version === undefined) continue;
      // Finder/timing evidence at 97% scale can identify the version even
      // when the local alignment search needs the full-size starting grid.
      // Both guesses consume the existing page-wide single-code budget.
      for (const candidate of mapping === fullMapping ? [mapping] : [mapping, fullMapping]) {
        if (budget-- <= 0 || !shouldContinue()) return [];
        const recovered = recoverRefinedQrRegion(image, candidate, region, version);
        if (recovered && acceptPayload(recovered.seal)) return [recovered];
      }
      if (budget <= 0) break;
    }
  }
  return [];
}

export function refineQuadrants(image, quadrants, bestCodes, shouldContinue, onSeal, acceptPayload = () => true) {
  let budget = 36;
  let best = bestCodes;
  for (const { mapping, regions, versions, codes } of quadrants) {
    const found = [...best];
    let seededVersion = codes[0]?.code?.version ?? best[0]?.code?.version ?? null;
    const order = [3, 2, 1, 0].sort((a, b) =>
      refinementScore(versions[b]) - refinementScore(versions[a]));
    for (const index of order) {
      const candidates = refinementVersions(versions[index], seededVersion, true);
      for (const version of candidates.slice(0, seededVersion ? 9 : 15)) {
        if (budget-- <= 0 || !shouldContinue()) return found.length > best.length ? found : best;
        const recovered = recoverRefinedQrRegion(image, mapping, regions[index], version);
        if (!recovered || !acceptPayload(recovered.seal)) continue;
        seededVersion = version;
        if (!found.some(other => other.seal === recovered.seal)) {
          found.push(recovered);
          onSeal?.(recovered.seal);
        }
        break;
      }
      if (budget <= 0) break;
    }
    if (found.length > best.length) best = found;
    if (best.length >= 4 || budget <= 0) break;
  }
  return best;
}

function refinePage(image, singles, quadrants, bestCodes, shouldContinue, onSeal, acceptPayload) {
  // Each layout's budget is shared by ALL orientations, formats and scales.
  // A four-quadrant miss can never consume the single-code allowance.
  singles.sort((a, b) => refinementScore(b.versions) - refinementScore(a.versions));
  quadrants.sort((a, b) => b.codes.length - a.codes.length || b.score - a.score);
  const singleFirst = !bestCodes.length &&
    refinementScore(singles[0]?.versions ?? []) > (quadrants[0]?.score ?? 0);
  if (singleFirst) {
    const recovered = refineSingles(image, singles, shouldContinue, acceptPayload);
    if (recovered.length) return recovered;
  }
  const recovered = refineQuadrants(image, quadrants, bestCodes, shouldContinue, onSeal, acceptPayload);
  return recovered.length || singleFirst ? recovered : refineSingles(image, singles, shouldContinue, acceptPayload);
}

// Preparation belongs to one frozen image. Complete paper measurements and
// public-pattern scores survive an early allowance; unfinished rankings do
// not become a cached claim that a layout is absent.
export function createPageAlignedScanner(source, { preparation, acceptPayload = () => true } = {}) {
  if (preparation && preparation.source !== source) {
    throw new Error("Photo scan preparation belongs to another image.");
  }
  let image, paperResult, contexts, nativePaperResult;
  let singlesPrepared = false, quadrantsPrepared = false;
  const interrupted = () => ({ status: "interrupted", reason: "deadline" });

  function paper(shouldContinue) {
    if (!shouldContinue()) return interrupted();
    if (paperResult) return paperResult;
    if (!source || !Number.isInteger(source.width) || !Number.isInteger(source.height)
      || source.width < 160 || source.height < 160 || source.width * source.height > MAX_PHOTO_PIXELS
      || source.data?.length !== source.width * source.height * 4) {
      return (paperResult = { status: "unavailable", reason: "invalid-image" });
    }
    if (preparation) {
      const observed = preparation.paper(shouldContinue);
      if (observed.status === "interrupted") return observed;
      image = observed.image;
      return (paperResult = observed);
    }
    if (!image) {
      // Native ImageData dimensions are prototype getters. Keep the original
      // pixels and PDF crop metadata when materializing this working view.
      image = { ...source, data: source.data, width: source.width, height: source.height };
      if (!image.bounds) {
        const paperColor = estimatePaperColor(image);
        if (paperColor[0] !== 1 || paperColor[2] !== 1) image = { ...image, paperColor };
      }
    }
    if (!shouldContinue()) return interrupted();
    const quad = locatePaper(image);
    return (paperResult = { status: quad ? "ready" : "unavailable", reason: quad ? "paper-found" : "no-page",
      image, quad });
  }

  function nativePaper(shouldContinue) {
    if (!shouldContinue()) return null;
    if (nativePaperResult) return nativePaperResult.quad;
    let interrupted = false;
    const continuing = () => { interrupted ||= !shouldContinue(); return !interrupted; };
    const quad = locatePaper(image, { nativeResolution: true, shouldContinue: continuing });
    if (interrupted) return null;
    // A completed negative is reusable; a cancelled measurement is not.
    nativePaperResult = { quad };
    return quad;
  }

  // Preview edges can sit a fraction of a native pixel inward. Reuse the
  // measured orientation/scale, but sample this missing region from the same
  // photo using native edges and its two best optically measured versions.
  function recoverWithNativePaper(region, orientation, scale, budget) {
    const quad = nativePaper(budget.shouldContinue);
    if (!quad || !quad.some((point, i) => distance(point, paperResult.quad[i]) > .05)) return null;
    const fullMapping = pageHomography(quad.map((_, i) => quad[(i + orientation) % 4]));
    if (!fullMapping) return null;
    const mapping = scalePageMapping(fullMapping, scale);
    const sampledImage = { ...image, paperAt: paperBrightnessMap(image, mapping) };
    const versions = chooseVersions(sampledImage, mapping, region, budget.shouldContinue).slice(0, 2);
    return decodeRegion(sampledImage, mapping, region, versions, budget);
  }

  function layouts(shouldContinue, fullPageOnly) {
    const observed = paper(shouldContinue);
    if (observed.status !== "ready") return observed;
    if (fullPageOnly ? singlesPrepared : quadrantsPrepared) return observed;
    if (!contexts) {
      contexts = [];
      // Keep every established physical format, margin, orientation and print
      // scale. Rotate coordinates before reconstructing public QR patterns.
      // A PDF reference raster can retain the page's public /Rotate value;
      // its crop bounds still describe the unrotated page coordinate system.
      // Select that known orientation without expanding the decode budget.
      const rotation = Number.isFinite(image.rotation) && image.rotation % 90 === 0
        ? ((image.rotation % 360) + 360) % 360 / 90 : 0;
      for (const orientation of image.bounds ? [rotation] : [0, 2, 1, 3]) {
        const orientedQuad = observed.quad.map((_, index) => observed.quad[(index + orientation) % 4]);
        const mapping = pageHomography(orientedQuad);
        if (!mapping) continue;
        const profiles = [...photoPageSizes(image, orientedQuad).flatMap(size =>
          [DEFAULT_WATERMARK_MARGIN_POINTS, MIN_WATERMARK_MARGIN_POINTS]
            .map(marginPoints => ({ size, marginPoints, legacy: false }))),
          { size: LETTER_PAGE_SIZE, legacy: true }];
        for (const scale of image.bounds ? [1] : [1, .97]) {
          const candidateMapping = scalePageMapping(mapping, scale);
          contexts.push({ mapping: candidateMapping, fullMapping: mapping, orientation, scale,
            entries: profiles.map(profile => ({ profile,
              singleRegion: pageWatermarkRegions(1, profile.size, profile)[0] })) });
        }
      }
    }
    // One score calculation is cancellable. Only its completed list may be
    // reused; an interrupted chooseVersions result can be a truncated list.
    const score = (sampledImage, mapping, region) => {
      let cancelled = false;
      const continuing = () => { cancelled ||= !shouldContinue(); return !cancelled; };
      const versions = chooseVersions(sampledImage, mapping, region, continuing);
      return cancelled ? null : versions;
    };
    for (const context of contexts) {
      if (!shouldContinue()) return interrupted();
      context.image ??= { ...image, paperAt: paperBrightnessMap(image, context.mapping) };
      for (const entry of context.entries) {
        if (!shouldContinue()) return interrupted();
        if (!entry.singleVersions) {
          const versions = score(context.image, context.mapping, entry.singleRegion);
          if (!versions) return interrupted();
          entry.singleVersions = versions;
        }
        if (fullPageOnly) continue;
        entry.regions ??= pageWatermarkRegions(4, entry.profile.size, entry.profile);
        entry.versions ??= [];
        for (let index = 0; index < entry.regions.length; index++) {
          if (entry.versions[index]) continue;
          const versions = score(context.image, context.mapping, entry.regions[index]);
          if (!versions) return interrupted();
          entry.versions[index] = versions;
        }
      }
    }
    singlesPrepared = true;
    if (!fullPageOnly) quadrantsPrepared = true;
    return observed;
  }

  const inspect = ({ shouldContinue = () => true } = {}) => {
    const observed = layouts(shouldContinue, true);
    if (observed.status !== "ready") return { status: observed.status, reason: observed.reason,
      candidateCount: 0, bestScore: 0, bestVersion: null };
    let candidateCount = 0, bestScore = 0, bestVersion = null;
    for (const context of contexts) for (const entry of context.entries) {
      candidateCount += entry.singleVersions.length;
      const best = entry.singleVersions[0];
      if (best?.score > bestScore) { bestScore = best.score; bestVersion = best.version; }
    }
    // Zero full-page candidates is uncertainty, not evidence against a
    // compact watermark, a four-piece page or later local refinement.
    return { status: "ready", candidateCount, bestScore, bestVersion };
  };

  const scan = ({ deep = false, shouldContinue = () => true, onSeal,
    fullPageOnly = false, maxAttempts = 64 } = {}) => {
    if (layouts(shouldContinue, fullPageOnly).status !== "ready") return [];
    const hypotheses = contexts.flatMap(context => context.entries.map(entry => {
      const versions = fullPageOnly ? [] : entry.versions;
      return { ...entry, image: context.image, mapping: context.mapping, fullMapping: context.fullMapping,
        orientation: context.orientation, scale: context.scale,
        regions: fullPageOnly ? [] : entry.regions, versions,
        score: versions.length ? Math.max(...versions.map(refinementScore)) : 0 };
    }));
    // Rank public evidence before matrix sampling. The attempt allowance is
    // still shared by every format and orientation in this scan call.
    hypotheses.sort((a, b) => Math.max(b.singleVersions[0]?.score ?? 0, b.score) -
      Math.max(a.singleVersions[0]?.score ?? 0, a.score));
    const budget = { remaining: maxAttempts, shouldContinue, acceptPayload }, singles = [], quadrants = [];
    let bestCodes = [], triedNative = false;
    for (const { image: sampledImage, mapping, fullMapping, profile, singleRegion, singleVersions,
      regions, versions, score, orientation, scale } of hypotheses) {
      if (!shouldContinue()) return bestCodes;
      const single = decodeRegion(sampledImage, mapping, singleRegion, singleVersions, budget);
      if (single) { onSeal?.(single.seal); return [single]; }
      const codes = [], foundByRegion = [];
      for (let i = 0; i < regions.length; i++) {
        const found = decodeRegion(sampledImage, mapping, regions[i], versions[i], budget);
        foundByRegion[i] = found;
        if (found && !codes.some(other => other.seal === found.seal)) {
          codes.push(found); onSeal?.(found.seal);
        }
      }
      // At most one native-edge retry per deep scan, before expensive grid
      // refinement. Keep the shared matrix/deadline allowance and checkpoint
      // each unique result before proceeding to another hypothesis.
      const missing = foundByRegion.findIndex(found => !found);
      if (deep && !image.bounds && !profile.legacy && codes.length === 3 && missing >= 0 &&
          !triedNative && budget.remaining > 0 && shouldContinue()) {
        triedNative = true;
        const recovered = recoverWithNativePaper(regions[missing], orientation, scale, budget);
        if (recovered && !codes.some(other => other.seal === recovered.seal)) {
          codes.push(recovered);
          onSeal?.(recovered.seal);
        }
      }
      if (codes.length > bestCodes.length) bestCodes = codes;
      if (codes.length === 4) return codes;
      if (deep && !image.bounds && !profile.legacy) {
        singles.push({ mapping, fullMapping, region: singleRegion, versions: singleVersions });
        if (!fullPageOnly) quadrants.push({ mapping, regions, versions, codes, score });
      }
    }
    return deep && !image.bounds ? refinePage(image, singles, quadrants, bestCodes, shouldContinue, onSeal, acceptPayload) : bestCodes;
  };

  return Object.freeze({ inspect, scan });
}

/** Synchronous photograph-only watermark recovery. The page and QR grids are
 * established from visible paper edges, not from metadata or a signing layout.
 * "pageAligned: false" is handled by callers as the legacy fallback path.
 */
export function scanPageAlignedImage(image, options = {}) {
  return createPageAlignedScanner(image, { preparation: options.preparation, acceptPayload: options.acceptPayload }).scan(options);
}

// A full-page watermark has predictable paper-relative placement. Try that
// measured grid before expensive local alignment, with one small decode
// allowance shared by all page formats, rotations and print-scale hypotheses.
// Misses retain the ordinary four-quadrant and deep-refinement fallback.
export function scanPageAlignedPreview(image, { shouldContinue = () => true, onSeal, preparation } = {}) {
  return scanPageAlignedImage(image, {
    deep: false, fullPageOnly: true, maxAttempts: 2, shouldContinue, onSeal, preparation,
  });
}

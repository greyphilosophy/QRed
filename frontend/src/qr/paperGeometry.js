import { paperColorChannel, photoLuminance } from "./paperColor.js";
import { previewForPaperEdges } from "./paperGeometryPreview.js";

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
  // The blank outer margin provides a continuous edge even where printed
  // glyphs obscure the interior.
  const cornerOffsets = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]];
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
    if (hi - lo < widthForEdges * 0.40) continue;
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
  if (pageWidth < widthForEdges * 0.35 || pageHeight < widthForEdges * 0.35 ||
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

// Unit-square-to-quadrilateral projective transform.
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

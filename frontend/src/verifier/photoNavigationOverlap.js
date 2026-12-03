import { ENTRY_URL, ENTRY_QR_SIZE, ENTRY_PANEL_WIDTH, ENTRY_PANEL_HEIGHT, ENTRY_QR_BOTTOM } from "../pdf/navigationQr.js";

const validBox = (box, { width, height }) => box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
  && box.x0 >= 0 && box.y0 >= 0 && box.x1 <= width && box.y1 <= height && box.x1 > box.x0 && box.y1 > box.y0;
const boxPolygon = box => [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 },
  { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 }];

function decodedCorners(code, dimensions) {
  if (code?.kind !== "navigation" || code.symbol?.data !== ENTRY_URL || code.symbol.version !== 1) return null;
  const points = ["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"]
    .map(key => code.symbol.location?.[key]);
  if (points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)
      || p.x < 0 || p.y < 0 || p.x > dimensions.width || p.y > dimensions.height)) return null;
  let turn;
  for (let i = 0; i < 4; i++) {
    const a = points[i], b = points[(i + 1) % 4], c = points[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!Number.isFinite(cross) || Math.abs(cross) < 1e-6 || (turn && Math.sign(cross) !== turn)) return null;
    turn = Math.sign(cross);
  }
  return points;
}

// This is only a conservative obstruction warning, never proof of who placed
// a code or an exemption for text inside its panel. Use the current compact
// panel's printed proportions only around a decoded, nearly upright V1 link.
function panelBounds(code, dimensions, points) {
  const [tl, tr, br, bl] = points;
  const unitX = (tr.x - tl.x + br.x - bl.x) / 42, unitY = (bl.y - tl.y + br.y - tr.y) / 42;
  if (unitX < 1 || unitY < 1 || Math.abs(unitX - unitY) > Math.min(unitX, unitY) * .1
      || Math.abs(tr.y - tl.y) > unitY || Math.abs(br.y - bl.y) > unitY
      || Math.abs(bl.x - tl.x) > unitX || Math.abs(br.x - tr.x) > unitX) return null;
  let tile = { x0: (tl.x + bl.x) / 2 - unitX * 4, y0: (tl.y + tr.y) / 2 - unitY * 4,
    x1: (tr.x + br.x) / 2 + unitX * 4, y1: (bl.y + br.y) / 2 + unitY * 4 };
  if (code.confirmedNavigationInk) {
    const proof = code.confirmedNavigationInk;
    // The exact pixel proof has better edges than optical finder estimates.
    // Reject malformed or unrelated proof geometry instead of expanding it.
    if (!validBox(proof, dimensions) || ["x0", "x1"].some(key => Math.abs(proof[key] - tile[key]) > unitX)
        || ["y0", "y1"].some(key => Math.abs(proof[key] - tile[key]) > unitY)) return null;
    tile = proof;
  }
  if (!validBox(tile, dimensions)) return null;
  const scaleX = (tile.x1 - tile.x0) / ENTRY_QR_SIZE, scaleY = (tile.y1 - tile.y0) / ENTRY_QR_SIZE;
  const x0 = tile.x0 - (ENTRY_PANEL_WIDTH - ENTRY_QR_SIZE) / 2 * scaleX;
  const y0 = tile.y0 - (ENTRY_PANEL_HEIGHT - ENTRY_QR_BOTTOM - ENTRY_QR_SIZE) * scaleY;
  // A copied panel can run off the page while its QR still decodes. Its
  // visible backing can obstruct a signed row; this clipped warning makes
  // no claim that the panel is complete, authentic or clear of source ink.
  const panel = { x0: Math.max(0, x0), y0: Math.max(0, y0),
    x1: Math.min(dimensions.width, x0 + ENTRY_PANEL_WIDTH * scaleX),
    y1: Math.min(dimensions.height, y0 + ENTRY_PANEL_HEIGHT * scaleY) };
  return validBox(panel, dimensions) ? panel : null;
}

// Separating axes distinguish a real intersection from an overlap of bounding
// boxes on a tilted page. Both decoded symbols and signed rows are convex.
function intersectsLine(polygon, region) {
  const axes = [];
  for (const points of [polygon, region]) {
    if (!Array.isArray(points) || points.length !== 4 ||
        points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return false;
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length], length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(length > 0)) return false;
      axes.push({ x: (a.y - b.y) / length, y: (b.x - a.x) / length });
    }
  }
  return axes.every(axis => {
    const projected = points => points.map(p => p.x * axis.x + p.y * axis.y);
    const a = projected(polygon), b = projected(region);
    return Math.min(Math.max(...a), Math.max(...b)) - Math.max(Math.min(...a), Math.min(...b)) > 1e-6;
  });
}

// Only a reliable authenticated mode-3 registration is supplied by the caller.
// Check every decoded navigation link, including duplicates: pixel accounting
// may decline those, but they can still obstruct signed text. No visual
// thumbnail is used to infer that any original area was empty.
// The worker supplies at most eight codes plus one caption-located fallback;
// signedPhotoLayout permits at most 4,000 rows, bounding this to 36,000 small
// polygon checks. No pixels, OCR retries or new scanner searches are involved.
export function navigationPanelOverlaps(layout, codes, dimensions, { pageNumber } = {}) {
  if (pageNumber !== 1 || !layout?.lines || !Array.isArray(codes) ||
      ![dimensions?.width, dimensions?.height].every(value => Number.isFinite(value) && value > 0)) return [];
  const findings = [], seen = new Set();
  for (const code of codes) {
    const corners = decodedCorners(code, dimensions);
    if (!corners) continue;
    const panel = panelBounds(code, dimensions, corners);
    // Rotation or a clipped quiet zone can prevent the full panel estimate.
    // The actually decoded on-page symbol can still cover signed text. Warn
    // for that polygon alone; do not invent surrounding backing or clear ink.
    const region = panel ? boxPolygon(panel) : corners;
    const bounds = panel || { x0: Math.min(...corners.map(p => p.x)), y0: Math.min(...corners.map(p => p.y)),
      x1: Math.max(...corners.map(p => p.x)), y1: Math.max(...corners.map(p => p.y)) };
    const key = JSON.stringify(region);
    if (seen.has(key)) continue;
    seen.add(key);
    const lines = layout.lines.filter(line => intersectsLine(line.polygon, region));
    if (lines.length) findings.push({ expected: lines.map(line => line.text).join("\n"), boxes: [bounds] });
  }
  return findings;
}

export function insideNavigationPanel(box, panel) {
  return box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite) && box.x1 > box.x0 && box.y1 > box.y0
    && box.x0 >= panel.x0 && box.y0 >= panel.y0 && box.x1 <= panel.x1 && box.y1 <= panel.y1;
}

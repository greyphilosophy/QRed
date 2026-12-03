import { createEntryQrSymbol, ENTRY_QR_SIZE, ENTRY_URL } from "../pdf/navigationQr.js";

const MAX_PROOF_PIXELS = 60000;

function grayAt(image, x, y) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
  const at = (y * image.width + x) * 4, value = image.data[at];
  return image.data[at + 3] === 255 && image.data[at + 1] === value && image.data[at + 2] === value ? value : null;
}

// Finder estimates can be a pixel out. Measure the top finder's actual seven-
// module edge, including its antialias coverage. This only proposes geometry;
// every original pixel must subsequently match the reconstructed symbol.
function measuredGrid(image, left, top, corner, estimatedUnit) {
  const y = Math.round(corner.y + estimatedUnit * .5) - top;
  let first = Math.round(corner.x + estimatedUnit * 3.5) - left, last = first;
  if (grayAt(image, first, y) !== 0) return null;
  while (grayAt(image, first - 1, y) === 0) first--;
  while (grayAt(image, last + 1, y) === 0) last++;
  const before = grayAt(image, first - 1, y), after = grayAt(image, last + 1, y);
  if (before === null || after === null || grayAt(image, first - 2, y) !== 255 || grayAt(image, last + 2, y) !== 255) return null;
  const start = left + first - 1 + before / 255;
  const end = left + last + 1 + (255 - after) / 255;
  const measuredSize = (end - start) * 29 / 7, size = Math.round(measuredSize);
  if (size < 40 || size > 180 || Math.abs(size - measuredSize) > .05) return null;
  const x = Math.round(start - 4 * size / 29), y0 = Math.round(corner.y - 4 * size / 29);
  if (Math.abs(x + 4 * size / 29 - start) > .03) return null;
  return { x, y: y0, size };
}

// Use the same bounded compound vector path and decimal coordinates that QRed
// prints. A different rasterizer, photograph, rotation or subpixel placement
// may decline this proof; none is made approximately equal to our template.
function drawTemplate(canvas, size) {
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "white"; context.fillRect(0, 0, size, size);
  const { modules } = createEntryQrSymbol(), unit = ENTRY_QR_SIZE / 29;
  context.translate(size * 4 / 29, size * 4 / 29);
  context.scale(size / ENTRY_QR_SIZE, size / ENTRY_QR_SIZE);
  context.beginPath();
  const rounded = value => Number(value.toFixed(4));
  for (let row = 0; row < 21; row++) for (let column = 0; column < 21;) {
    if (!modules.get(row, column)) { column++; continue; }
    const start = column;
    while (column < 21 && modules.get(row, column)) column++;
    context.rect(rounded(start * unit), rounded(row * unit), rounded((column - start) * unit), rounded(unit));
  }
  context.fillStyle = "black"; context.fill();
  return context.getImageData(0, 0, size, size).data;
}

function matchesEveryPixel(image, template, x, y, size) {
  if (x < 0 || y < 0 || x + size > image.width || y + size > image.height) return false;
  for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) {
    const actual = ((y + row) * image.width + x + column) * 4, expected = (row * size + column) * 4;
    for (let channel = 0; channel < 4; channel++) if (image.data[actual + channel] !== template[expected + channel]) return false;
  }
  return true;
}

// A decoded URL alone does not establish that nearby OCR is QR artwork. This
// proof starts AFTER optical decoding, then checks retained original pixels,
// not the contrast copy. Exact equality includes all light modules and the
// four-module quiet zone, so even a one-level faint addition prevents proof.
export function confirmNavigationInk(canvas, codes, { pageNumber, signal } = {}) {
  signal?.throwIfAborted();
  const links = codes.filter(code => code.kind === "navigation");
  if (pageNumber !== 1 || links.length !== 1 || !canvas.getContext) return codes;
  const code = links[0], symbol = code.symbol;
  if (symbol?.data !== ENTRY_URL || symbol.version !== 1) return codes;
  const points = ["topLeftCorner", "topRightCorner", "bottomRightCorner", "bottomLeftCorner"].map(key => symbol.location?.[key]);
  if (points.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y))) return codes;
  const [tl, tr, br, bl] = points, unit = (tr.x - tl.x) / 21;
  if (unit < 1.5 || unit > 6 || Math.abs(tr.y - tl.y) > unit * .4 || Math.abs(bl.x - tl.x) > unit * .4
    || Math.abs(br.x - tr.x) > unit * .4 || Math.abs(br.y - bl.y) > unit * .4
    || Math.abs(bl.y - tl.y - unit * 21) > unit) return codes;
  const left = Math.floor(tl.x - unit * 4 - 3), top = Math.floor(tl.y - unit * 4 - 3);
  const width = Math.ceil(unit * 29 + 8), height = width;
  if (left < 0 || top < 0 || left + width > canvas.width || top + height > canvas.height || width * height > MAX_PROOF_PIXELS) return codes;
  const image = canvas.getContext("2d", { willReadFrequently: true }).getImageData(left, top, width, height);
  const grid = measuredGrid(image, left, top, tl, unit);
  if (!grid) return codes;
  const template = document.createElement("canvas");
  try {
    const pixels = drawTemplate(template, grid.size);
    // Only three integer row positions are considered. Finding a match never
    // changes pixels or expands the OCR word area that can be accounted for.
    for (const offset of [0, -1, 1]) {
      signal?.throwIfAborted();
      const y = grid.y + offset;
      if (!matchesEveryPixel(image, pixels, grid.x - left, y - top, grid.size)) continue;
      // The exact comparison includes the quiet zone. OCR boxes may extend
      // beyond the modules into that proved white space; retain precisely the
      // complete checked square, without extending to the surrounding panel.
      const confirmedNavigationInk = { x0: grid.x, y0: y,
        x1: grid.x + grid.size, y1: y + grid.size };
      return codes.map(item => item === code ? { ...item, confirmedNavigationInk } : item);
    }
    return codes;
  } finally { template.width = template.height = 0; }
}

import { textBounds } from "../pdf/textBounds.js";

// Only the rendered page blob owns its untrusted text. Replacing or dropping
// that capture releases the association along with the image.
const layers = new WeakMap();
const normalize = text => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");

export async function attachPdfLayer(blob, page, viewport) {
  try {
    const { items } = await page.getTextContent();
    const runs = [];
    let length = 0;
    for (const item of items) {
      if (!item.str?.trim()) continue;
      length += item.str.length;
      if (length > 128000 || runs.length >= 4096) {
        layers.set(blob, { runs, incomplete: true });
        return;
      }
      runs.push({ text: item.str.trim(), bounds: textBounds(item, viewport) });
    }
    layers.set(blob, { runs });
  } catch {
    layers.set(blob, { runs: [], incomplete: true });
  }
}

function rotate({ left, top, right, bottom }, { width, height, turns = 0 }) {
  const box = [
    [left, top, right, bottom],
    [width - bottom, left, width - top, right],
    [width - right, height - bottom, width - left, height - top],
    [top, height - right, bottom, height - left],
  ][turns];
  return { x0: Math.max(0, box[0]), y0: Math.max(0, box[1]), x1: Math.min(width, box[2]), y1: Math.min(height, box[3]) };
}

export function comparePdfLayer(blob, reading) {
  const layer = layers.get(blob);
  if (!layer) return undefined;
  const items = [];
  const words = reading.words.filter(w => w.bbox && w.text);
  let incomplete = layer.incomplete, budget = 2000000;
  for (const { text, bounds } of layer.runs) {
    if ((budget -= words.length) < 0 || items.length >= 48) { incomplete = true; break; }
    const box = rotate(bounds, reading);
    const { x0, y0, x1, y1 } = box;
    const visible = x1 > x0 && y1 > y0;
    const nearby = visible ? words.filter(({ bbox: b }) => {
      const y = (b.y0 + b.y1) / 2;
      return y >= y0 && y <= y1 && b.x0 < x1 && b.x1 > x0;
    }).sort((a, b) => a.bbox.x0 - b.bbox.x0) : [];
    const observed = nearby.map(w => w.text).join(" ");
    const embedded = normalize(text);
    if (normalize(observed) === embedded) continue;
    if (!/\d/u.test(embedded) && nearby.length === 1 && nearby[0].bbox.x1 - nearby[0].bbox.x0 > (x1 - x0) * 1.3 &&
        normalize(observed).includes(embedded)) continue;
    if (text.length > 240 || observed.length > 240) incomplete = true;
    items.push({ id: "pdf-layer-" + items.length, status: "uncertain", layer: true,
      reason: "Possible hidden PDF text", fieldLabel: "Possible hidden PDF text",
      difference: { expected: text.slice(0, 240), observed: observed.slice(0, 240), boxes: visible ? [box] : [], highlight: "uncertain" },
      notes: ["Compare the embedded text with the visible page. Covered text, a searchable scan or an OCR error can explain the difference."] });
  }
  if (incomplete) items.push({ id: "pdf-layer-incomplete", status: "uncertain", layer: true,
    reason: "PDF text check incomplete", fieldLabel: "PDF text check incomplete",
    difference: { boxes: [] }, notes: ["Some embedded text could not be checked. Inspect the original PDF."] });
  return { state: incomplete ? "incomplete" : items.length ? "review" : layer.runs.length ? "compared" : "no-text", items };
}

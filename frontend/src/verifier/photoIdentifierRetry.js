import { indicesInsidePhotoCrop } from "./photoTextLayout.js";
import { OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";

function identifierKind(text) {
  if (typeof text !== "string" || text.length > 254) return null;
  if (/^[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(text)) return "email";
  if (/^(?:https?:\/\/|www\.)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?:[/?#][^\s<>]*)?$/iu.test(text)) return "url";
  return null;
}

// Isolate one complete identifier only when every other word on its located
// row is accounted for. Missing words, additions, split tokens or ambiguous
// row membership still get the ordinary full-row reading.
export function identifierRetry(words, line, questioned, { width, height }) {
  if (!line.text || line.ambiguousAssignment) return null;
  const disputed = line.wordIndices.filter(i => questioned.has(i));
  if (disputed.length !== 1) return null;
  const index = disputed[0], first = words[index], kind = identifierKind(first.text);
  if (!kind || !Number.isFinite(first.confidence) || first.confidence >= OCR_REVIEW_THRESHOLD) return null;
  const expected = line.text.trim().split(/\s+/u);
  if (expected.length !== line.wordIndices.length || !line.wordIndices.every((i, j) => i === index
    ? identifierKind(expected[j]) === kind : words[i].text.normalize("NFC") === expected[j].normalize("NFC"))) return null;
  const b = first.bbox;
  if (!b || ![b.x0, b.x1, b.y0, b.y1].every(Number.isFinite) || b.x0 < 0 || b.y0 < 0
      || b.x1 > width || b.y1 > height || b.x1 <= b.x0 || b.y1 <= b.y0) return null;
  const h = b.y1 - b.y0, horizontal = Math.max(2, Math.round(h * .12));
  const bbox = { x0: Math.floor(b.x0 - horizontal), x1: Math.ceil(b.x1 + horizontal),
    y0: Math.floor(b.y0 - Math.max(2, Math.round(h * .18))), y1: Math.ceil(b.y1 + Math.max(2, Math.round(h * .24))) };
  if (bbox.x0 < 0 || bbox.y0 < 0 || bbox.x1 > width || bbox.y1 > height) return null;
  const indices = indicesInsidePhotoCrop(words, bbox);
  return indices?.length === 1 && indices[0] === index ? { bbox, indices, priority: -1, identifierKind: kind } : null;
}

// Use the same immutable original frame that produced the first word. An
// added white margin changes segmentation context without deleting any ink.
export function identifierReadingCanvas(original, box, budget) {
  const scale = 2, border = 12, width = box.x1 - box.x0, height = box.y1 - box.y0;
  const w = width * scale + border * 2, h = height * scale + border * 2;
  if (w * h > budget) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(original, box.x0, box.y0, width, height, border, border, width * scale, height * scale);
  return { canvas, project: b => ({ x0: box.x0 + (b.x0 - border) / scale, x1: box.x0 + (b.x1 - border) / scale,
    y0: box.y0 + (b.y0 - border) / scale, y1: box.y0 + (b.y1 - border) / scale }) };
}

export function completeIdentifierReading(candidate, first, read, project) {
  if (read.length !== 1 || identifierKind(read[0].text) !== candidate.identifierKind || !read[0].bbox) return [];
  const b = project(read[0].bbox), before = first.bbox;
  // Allow one original pixel of rounding at either edge; a closer crop may
  // not settle a prefix/suffix by dropping or moving its original extent.
  if (!["x0", "x1", "y0", "y1"].every(k => Number.isFinite(b[k]) && Math.abs(b[k] - before[k]) <= 1)) return [];
  return [{ ...read[0], bbox: b, lineId: first.lineId }];
}

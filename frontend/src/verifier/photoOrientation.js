import { recognizedWords } from "../ocrEngine.js";

export function drawPhotoRegion(context, source, x, y, width, height, dx, dy, dw, dh) {
  const { turns, original } = source;
  if (!turns) {
    context.drawImage(source, x, y, width, height, dx, dy, dw, dh);
    return;
  }
  const right = original.naturalWidth, bottom = original.naturalHeight;
  const crop = [
    null,
    [y, bottom - x - width, height, width],
    [right - x - width, bottom - y - height, width, height],
    [right - y - height, x, height, width],
  ][turns];
  context.save();
  context.translate(dx + dw / 2, dy + dh / 2);
  context.rotate(turns * Math.PI / 2);
  const [w, h] = turns % 2 ? [dh, dw] : [dw, dh];
  context.drawImage(original, ...crop, -w / 2, -h / 2, w, h);
  context.restore();
}

function rotatedCanvas(source, turns, scale = 1) {
  const canvas = document.createElement("canvas");
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  canvas.width = turns % 2 ? height : width;
  canvas.height = turns % 2 ? width : height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(turns * Math.PI / 2);
  ctx.drawImage(source, -width / 2, -height / 2, width, height);
  ctx.resetTransform();
  return canvas;
}

function horizontalText(data) {
  let score = 0;
  for (const { bbox, text, confidence } of recognizedWords(data, 0)) {
    if (!bbox || bbox.x1 - bbox.x0 < bbox.y1 - bbox.y0 || confidence < 65) continue;
    const letters = text.match(/[a-z]/gi)?.length || 0;
    if (letters >= 2) score += Math.min(letters, 8) * confidence / 100;
  }
  return score;
}

export async function detectPhotoTurns(source, worker, prepareImage, signal) {
  const small = rotatedCanvas(source, 0, Math.min(1, 1100 / Math.max(source.width, source.height)));
  let prepared;
  try {
    prepared = await prepareImage(small, { signal });
    const { canvas, qrTurns } = prepared;
    const candidates = new Set([qrTurns ?? 0, 0, 2, 1, 3]);
    let best = 0, bestScore = 0;
    for (const turns of candidates) {
      signal?.throwIfAborted();
      const probe = turns ? rotatedCanvas(canvas, turns) : canvas;
      try {
        const { data } = await worker.recognize(probe, {}, { blocks: true, text: true });
        signal?.throwIfAborted();
        const score = horizontalText(data);
        if (score > bestScore) { best = turns; bestScore = score; }
        if (score >= 14) return turns;
      } finally {
        if (turns) probe.width = probe.height = 0;
      }
    }
    return bestScore >= 5 ? best : qrTurns ?? 0;
  } finally {
    small.width = small.height = 0;
    if (prepared) prepared.canvas.width = prepared.canvas.height = 0;
  }
}

export async function orientPhoto(canvas, reader, signal, override) {
  const turns = override ?? await reader.detectTurns?.(canvas, signal) ?? 0;
  signal?.throwIfAborted();
  if (!turns) return { canvas, turns };
  const rotated = rotatedCanvas(canvas, turns);
  canvas.width = canvas.height = 0;
  return { canvas: rotated, turns };
}

export function photoBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error("This browser cannot display the page photo."));
  }, "image/png"));
}

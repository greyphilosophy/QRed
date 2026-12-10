export function dateBox(start, end) {
  const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y);
  const width = Math.abs(end.x - start.x), height = Math.abs(end.y - start.y);
  return width >= 12 && height >= 4 && width >= height ? { x, y, width, height } : null;
}

export function drawDateCrop(canvas, page, { x, y, width, height }, factor = 1) {
  const scale = Math.min(8, 420 / width, 140 / height) * factor;
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(page, x, y, width, height, 0, 0, canvas.width, canvas.height);
}

export async function readBirthDate(reader, page, box, signal) {
  const observations = new Set();
  for (const factor of [1, .5]) {
    signal.throwIfAborted();
    const crop = document.createElement("canvas");
    try {
      drawDateCrop(crop, page, box, factor);
      const { words, originalReading } = await reader.read(crop);
      signal.throwIfAborted();
      for (const pass of [words, originalReading].filter(Boolean)) {
        const text = pass.map(word => word.text).join(" ").trim();
        observations.add(/^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null);
      }
    } finally { crop.width = crop.height = 0; }
  }
  return [...observations];
}

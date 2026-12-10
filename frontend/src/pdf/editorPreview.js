import { AnnotationMode } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createPdfLoadingTask } from "./readPdfText.js";

const PREVIEW_EDGE = 1800;
const THUMBNAIL_EDGE = 160;
const BOX_INSET = 3;
const MIN_BOX = 90;
const MAX_SUGGESTIONS = 8;

// Search from white interior corners. All four sides must have continuous
// outlines. Inset the proposal in displayed points, including on rotated pages.
function emptySquares({ data, width, height }, scale) {
  const results = [];
  const minimum = Math.max(48, Math.ceil((MIN_BOX + 2 * BOX_INSET) * scale));
  const white = p => data[p] === 255 && data[p + 1] === 255 && data[p + 2] === 255;
  const edge = p => Math.min(data[p], data[p + 1], data[p + 2]) < 225;
  const row = width * 4;
  let work = width * height * 2;
  for (let y = 1; y + minimum < height; y++) {
    for (let x = 1; x + minimum < width; x++) {
      const start = y * row + x * 4;
      if (!edge(start - 4) || !edge(start - row) || !white(start)) continue;
      let w = 0, h = 0;
      while (x + w < width && white(start + w * 4)) w++;
      if (w < minimum || x + w === width) continue;
      while (y + h < height && white(start + h * row)) h++;
      if (h < minimum || y + h === height || Math.abs(w - h) > 2) continue;
      work -= w * h;
      if (work < 0) return results;
      let clear = true;
      for (let i = 0; clear && i < w; i++) {
        clear = edge(start + i * 4 - row) && edge(start + i * 4 + h * row);
      }
      for (let j = 0; clear && j < h; j++) {
        const left = start + j * row;
        clear = edge(left - 4) && edge(left + w * 4);
        for (let i = 0; clear && i < w; i++) clear = white(left + i * 4);
      }
      if (!clear) continue;
      const size = Math.floor(Math.min(w, h) / scale - 2 * BOX_INSET);
      results.push({ x: Math.ceil(x / scale) + BOX_INSET, y: Math.ceil(y / scale) + BOX_INSET, size });
      if (results.length === MAX_SUGGESTIONS) return results;
    }
  }
  return results;
}

async function renderPreview(pdf, pageNumber, canvas, thumbnail, signals) {
  const check = () => signals.forEach(signal => signal.throwIfAborted());
  check();
  const page = await pdf.getPage(pageNumber);
  let surface, task;
  const cancel = () => task.cancel();
  try {
    check();
    const { width, height } = page.getViewport({ scale: 1 });
    if (![width, height].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error("Invalid page size");
    }
    const limit = thumbnail ? THUMBNAIL_EDGE : PREVIEW_EDGE;
    const scale = Math.min(2, limit / Math.max(width, height));
    const viewport = page.getViewport({ scale });
    surface = pdf.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    task = page.render({ canvasContext: surface.context, viewport, annotationMode: AnnotationMode.ENABLE });
    signals.forEach(signal => signal.addEventListener("abort", cancel));
    await task.promise;
    check();
    const image = surface.canvas;
    const suggestions = thumbnail ? [] : emptySquares(
      surface.context.getImageData(0, 0, image.width, image.height), scale);
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return { width, height, suggestions };
  } catch (error) {
    check();
    throw new Error("Could not preview this PDF page.", { cause: error });
  } finally {
    signals.forEach(signal => signal.removeEventListener("abort", cancel));
    if (surface) pdf.canvasFactory.destroy(surface);
    page.cleanup();
  }
}

// One local document and one temporary raster at a time, even when the
// thumbnail strip and the selected page request renders together.
export async function openEditorPreview(file, { signal } = {}) {
  signal?.throwIfAborted();
  const loading = await createPdfLoadingTask(file, signal);
  let pdf, stopOpening;
  try {
    signal?.throwIfAborted();
    const stopped = new Promise((_, reject) => {
      stopOpening = () => reject(signal.reason);
      signal?.addEventListener("abort", stopOpening, { once: true });
    });
    pdf = await Promise.race([loading.promise, stopped]);
    signal?.throwIfAborted();
    if (!pdf.numPages) throw new Error("The PDF has no pages");
  } catch (error) {
    await loading.destroy();
    signal?.throwIfAborted();
    throw new Error("Could not open the PDF for preview.", { cause: error });
  } finally {
    signal?.removeEventListener("abort", stopOpening);
  }

  const lifetime = new AbortController();
  let pending = Promise.resolve(), closed;
  function render(pageNumber, canvas, { thumbnail = false, signal: request } = {}) {
    const signals = [lifetime.signal, request].filter(Boolean);
    const result = pending.then(() => renderPreview(pdf, pageNumber, canvas, thumbnail, signals));
    pending = result.catch(() => {});
    return result;
  }
  function close() {
    if (!closed) {
      signal?.removeEventListener("abort", stop);
      lifetime.abort();
      closed = pending.then(() => loading.destroy());
    }
    return closed;
  }
  const stop = () => { void close().catch(() => {}); };
  signal?.addEventListener("abort", stop, { once: true });
  return { pageCount: pdf.numPages, render, close };
}

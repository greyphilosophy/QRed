import { snapshotScanPhoto } from "./scanPhotos.js";

// A lazy, bounded raster of a known physical page. The caller supplies either
// the immutable authenticated body or the untouched uploaded fallback Blob.
export async function renderPdfPagePhoto(file, pageNumber, signal) {
  const { withPdfDocument, renderPdfPage } = await import("../pdf/readPdfText.js");
  return withPdfDocument(file, async pdf => {
    signal?.throwIfAborted();
    const page = await pdf.getPage(pageNumber), viewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 4096 / Math.max(viewport.width, viewport.height),
      Math.sqrt(6_000_000 / (viewport.width * viewport.height)));
    const image = await renderPdfPage(pdf, pageNumber, scale, { reference: true });
    signal?.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    try {
      canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
      return await snapshotScanPhoto(canvas);
    } finally { canvas.width = canvas.height = 0; }
  });
}

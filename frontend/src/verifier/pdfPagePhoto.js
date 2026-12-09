import { loadPdfTools } from "../pdf/loadPdfTools.js";
import { snapshotScanPhoto } from "./scanPhotos.js";
import { pdfOcrViewport } from "../pdf/pdfOcrViewport.js";

// A lazy, bounded raster of a known physical page. The caller supplies either
// the immutable authenticated body or the untouched uploaded fallback Blob.
export async function renderPdfPagePhoto(file, pageNumber, signal) {
  const { withPdfDocument, renderPdfPage } = await loadPdfTools();
  return withPdfDocument(file, async pdf => {
    signal?.throwIfAborted();
    const page = await pdf.getPage(pageNumber);
    const image = await renderPdfPage(pdf, pageNumber, pdfOcrViewport(page).scale, { reference: true });
    signal?.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    try {
      canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
      return await snapshotScanPhoto(canvas);
    } finally { canvas.width = canvas.height = 0; }
  });
}

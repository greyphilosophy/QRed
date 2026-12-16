import { attachPdfLayer } from "./pdfLayer.js";
import { loadPdfTools } from "../pdf/loadPdfTools.js";
import { snapshotScanPhoto } from "./scanPhotos.js";
import { pdfOcrViewport } from "../pdf/pdfOcrViewport.js";

export async function withPdfPageCanvas(image, consume) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width; canvas.height = image.height;
  try {
    canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    return await consume(canvas);
  } finally { canvas.width = canvas.height = 0; }
}

// A lazy, bounded raster of a known physical page. The caller supplies either
// the immutable authenticated body or the untouched uploaded fallback Blob.
export async function renderPdfPagePhoto(file, pageNumber, signal, onPageCount) {
  const { withPdfDocument, renderPdfPage } = await loadPdfTools();
  return withPdfDocument(file, async pdf => {
    signal?.throwIfAborted();
    onPageCount?.(pdf.numPages);
    const page = await pdf.getPage(pageNumber);
    const viewport = pdfOcrViewport(page);
    const image = await renderPdfPage(pdf, pageNumber, viewport.scale, { reference: true });
    signal?.throwIfAborted();
    const blob = await withPdfPageCanvas(image, snapshotScanPhoto);
    await attachPdfLayer(blob, page, viewport);
    signal?.throwIfAborted();
    return blob;
  });
}

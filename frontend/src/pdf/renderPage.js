import { AnnotationMode } from "pdfjs-dist/legacy/build/pdf.mjs";

// Render the visible crop with annotations, without changing the original PDF.
// Rotation zero gives layout coordinates in the page's own coordinate system;
// the saved page retains its original rotation and crop.
export async function renderPdfPage(pdf, number, scale = 2, { reference = false } = {}) {
  const page = await pdf.getPage(number);
  const viewport = page.getViewport({ scale, rotation: reference ? page.rotate : 0 });
  if (viewport.width * viewport.height > 12_000_000) throw new Error("This page is too large for experimental watermark sealing. Choose a footer layout.");
  if (!reference && page.userUnit !== 1) throw new Error("Experimental watermarks do not support this PDF's custom page units. Choose a footer layout.");
  const canvas = pdf.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    await page.render({ canvasContext: canvas.context, viewport, annotationMode: AnnotationMode.ENABLE }).promise;
    const image = canvas.context.getImageData(0, 0, canvas.canvas.width, canvas.canvas.height);
    const [x, y, right, top] = page.view;
    return { data: image.data, width: image.width, height: image.height, scale, rotation: viewport.rotation,
      bounds: { x, y, width: right - x, height: top - y } };
  } finally {
    pdf.canvasFactory.destroy(canvas);
    page.cleanup();
  }
}

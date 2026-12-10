import { AnnotationMode, AnnotationType, getDocument, GlobalWorkerOptions, OPS, version } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { sealingCheckpoint } from "./sealingProgress.js";
import { canonicalizeText } from "../qredSealer.js";
import { createSourceOcr } from "./sourceOcr.js";
import { addSourceReadings } from "./sourceReadings.js";

// Vite emits a same-origin worker for production/offline use. In Node, PDF.js
// uses its own fake-worker module so the same extractor can run in tests.
if (typeof window !== "undefined" && typeof Worker !== "undefined") {
  GlobalWorkerOptions.workerSrc = workerUrl;
}

const formError = "This PDF still contains interactive form fields after preparation. Export or print it to a text PDF and check every value before sealing.";

async function pdfAssetBase() {
  if (import.meta.env.SSR) {
    const { createRequire } = await import("node:module");
    const { dirname } = await import("node:path");
    return `${dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"))}/`;
  }
  return `${import.meta.env.BASE_URL}pdfjs/${version}/`;
}

async function assertReadableFonts(page, pageNumber) {
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const ids = new Set();
  fnArray.forEach((operation, index) => {
    if (operation === OPS.setFont) ids.add(argsArray[index][0]);
    if (operation === OPS.setGState) {
      for (const [name, value] of argsArray[index][0]) {
        if (name === "Font") ids.add(value[0]);
      }
    }
  });
  for (const id of ids) {
    const font = await new Promise((resolve) => page.commonObjs.get(id, resolve));
    if (!font || typeof font !== "object") {
      throw new Error(`Cannot reliably read all text on PDF page ${pageNumber}: a font or character map could not be loaded. Reconnect and retry, or export a PDF with embedded fonts.`);
    }
  }
}

export async function createPdfLoadingTask(file, signal) {
  const assetBase = await pdfAssetBase();
  const data = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  return getDocument({
    data,
    cMapUrl: `${assetBase}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assetBase}standard_fonts/`,
    wasmUrl: `${assetBase}wasm/`,
    // Node canvas may substitute a partial system font and silently omit
    // alphabetic glyphs. Use the bundled font programs for reliable evidence
    // and preflight there; retain browser system-font behavior.
    useSystemFonts: !import.meta.env.SSR,
    // QRed consumes core rendering/text APIs only. Never attach a PDF viewer
    // scripting manager or execute document JavaScript/actions.
    isEvalSupported: false,
    stopAtErrors: true,
  });
}

export async function withPdfDocument(file, read) {
  const task = await createPdfLoadingTask(file);
  try {
    const pdf = await task.promise;
    if (!pdf.numPages) throw new Error("The PDF has no pages");
    return await read(pdf);
  } finally {
    await task.destroy();
  }
}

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

export async function extractPdfPageTexts(file) {
  return withPdfDocument(file, async (pdf) => {
    const { info } = await pdf.getMetadata();
    if (info.IsAcroFormPresent || info.IsXFAPresent) throw new Error(formError);
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const annotations = await page.getAnnotations();
      if (annotations.some((annotation) => annotation.annotationType === AnnotationType.WIDGET)) throw new Error(formError);
      await assertReadableFonts(page, number);
      const { items } = await page.getTextContent();
      let text = "";
      for (const item of items) {
        if (typeof item.str !== "string") continue;
        text += item.str;
        if (item.hasEOL) text += "\n";
      }
      pages.push(text.trim());
      page.cleanup();
    }
    return pages;
  });
}

// Read one page at a time so a long PDF does not retain all its full-size
// rasters. The consumer keeps only its compact signed evidence.
export async function readPdfPagesWithEvidence(file, consume, { signal, onProgress, captureBaseline = true, preparedPage } = {}) {
  const reader = createSourceOcr();
  try {
    return await withPdfDocument(file, async pdf => {
      const { info } = await pdf.getMetadata();
      if (info.IsAcroFormPresent || info.IsXFAPresent) throw new Error(formError);
      const result = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        await sealingCheckpoint({ signal, onProgress }, "reading", number, pdf.numPages);
        const existing = preparedPage?.(number, pdf.numPages);
        if (existing) {
          result.push(existing);
          continue;
        }
        const page = await pdf.getPage(number);
        if ((await page.getAnnotations()).some(annotation => annotation.annotationType === AnnotationType.WIDGET)) throw new Error(formError);
        await assertReadableFonts(page, number);
        const { items } = await page.getTextContent();
        const viewport = page.getViewport({ scale: 1 });
        const width = viewport.width, height = viewport.height;
        let text = "", lineText = "", bounds = null;
        const lines = [];
        const finishLine = () => {
          if (lineText.trim() && bounds) lines.push({ x: bounds.left / width, y: bounds.top / height,
            width: (bounds.right - bounds.left) / width, height: (bounds.bottom - bounds.top) / height });
          lineText = ""; bounds = null;
        };
        for (const item of items) {
          if (typeof item.str !== "string") continue;
          text += item.str; lineText += item.str;
          if (item.str.trim()) {
            // PDF text transforms map baseline coordinates. Include ascent and
            // descent conservatively; these are locations, not exact glyph masks.
            const [a, b, c, d, x, y] = item.transform;
            const scaleX = Math.hypot(a, b) || 1, scaleY = Math.hypot(c, d) || 1;
            const corners = [];
            for (const along of [0, item.width]) for (const up of [-0.25 * item.height, item.height]) {
              corners.push(viewport.convertToViewportPoint(x + a / scaleX * along + c / scaleY * up,
                y + b / scaleX * along + d / scaleY * up));
            }
            const box = { left: Math.min(...corners.map(p => p[0])), top: Math.min(...corners.map(p => p[1])),
              right: Math.max(...corners.map(p => p[0])), bottom: Math.max(...corners.map(p => p[1])) };
            bounds = bounds ? { left: Math.min(bounds.left, box.left), top: Math.min(bounds.top, box.top),
              right: Math.max(bounds.right, box.right), bottom: Math.max(bounds.bottom, box.bottom) } : box;
          }
          if (item.hasEOL) { text += "\n"; finishLine(); }
        }
        finishLine();
        text = canonicalizeText(text.trim());
        const scale = Math.min(1.5, 1200 / Math.max(width, height));
        const image = await renderPdfPage(pdf, number, scale, { reference: true });
        // An explicit blank marker requires every rendered pixel to be white.
        // A very pale/tiny mark may disappear in VQ but is never called blank here.
        const blank = !text && image.data.every((value, index) => index % 4 === 3 || value === 255);
        const validLines = lines.length === text.split("\n").filter(line => line.trim()).length ? lines : [];
        let readings = { text, lines: validLines }, ocrUnavailable = false;
        if (!blank) {
          try {
            await sealingCheckpoint({ signal, onProgress }, "recognizing", number, pdf.numPages);
            const words = await reader.read(page, pdf.canvasFactory, signal);
            readings = addSourceReadings(text, validLines, words);
            const capture = typeof captureBaseline === "function" ? captureBaseline(number) : captureBaseline;
            const ocrBaseline = capture && await reader.readBaseline(page, pdf.canvasFactory, readings, signal,
              () => sealingCheckpoint({ signal, onProgress }, "rechecking", number, pdf.numPages));
            if (ocrBaseline) readings.ocrBaseline = ocrBaseline;
          } catch (error) {
            signal?.throwIfAborted();
            // Keep a previously supported offline seal usable if the model
            // could not load. The signing UI identifies every affected page.
            if (error.name !== "SourceOcrUnavailable") throw error;
            ocrUnavailable = true;
          }
        }
        // Evidence compression/visual sampling can do substantial synchronous
        // work after OCR finishes. Give pending input another task boundary.
        await sealingCheckpoint({ signal, onProgress }, blank ? undefined : "encoding", number, pdf.numPages);
        result.push(await consume({ ...readings, width, height, image, blank, ocrUnavailable, hasPdfText: Boolean(text),
          pageNumber: number, pageCount: pdf.numPages }));
        page.cleanup();
      }
      return result;
    });
  } finally { await reader.close(); }
}

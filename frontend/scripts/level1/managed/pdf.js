import { getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";
import worker from "qred:renderer";
import { renderPdfPage } from "../../../src/pdf/renderPage.js";

async function withPdfDocument(file, read) {
  const data = new Uint8Array(await file.arrayBuffer());
  const url = URL.createObjectURL(new Blob([worker], { type: "text/javascript" }));
  let task, port, renderer, timer;
  try {
    port = new Worker(url);
    const failure = new Promise((_, reject) => {
      port.onerror = port.onmessageerror = () => reject(new Error("PDF renderer unavailable"));
      timer = setTimeout(() => reject(new Error("PDF scan timed out")), 120000);
    });
    renderer = PDFWorker.create({ port });
    task = getDocument({ data, worker: renderer, useSystemFonts: true, useWasm: false,
      useWorkerFetch: false, isEvalSupported: false, stopAtErrors: true });
    const pdf = await Promise.race([task.promise, failure]);
    if (!pdf.numPages || pdf.numPages > 64) throw new Error("PDF outside evaluation limits");
    return await Promise.race([read(pdf), failure]);
  } finally {
    clearTimeout(timer);
    task?.destroy().catch(() => {});
    renderer?.destroy();
    port?.terminate();
    URL.revokeObjectURL(url);
  }
}

export const loadPdfTools = () => ({ withPdfDocument, renderPdfPage });

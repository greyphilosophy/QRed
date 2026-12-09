export class PdfToolsLoadError extends Error {
  constructor(cause) {
    super("QRed couldn’t load its PDF tools. Go online, open QRed in a new tab and choose your PDF again.", { cause });
  }
}

export async function loadPdfTools() {
  try {
    return await import("./pdfTools.js");
  } catch (cause) {
    throw new PdfToolsLoadError(cause);
  }
}

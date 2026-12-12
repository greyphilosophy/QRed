import { orientPhoto, photoBlob } from "../verifier/photoOrientation.js";
import { recognizedWords } from "../ocrEngine.js";
import { createPhotoOcrReader, openPagePhoto } from "../verifier/photoOcr.js";
import { MAX_PHOTO_TOKENS } from "../verifier/photoTextComparison.js";

function readingCanvas(page, scale) {
  if (scale === 1) return page;
  const enlarged = document.createElement("canvas");
  enlarged.width = page.width * scale;
  enlarged.height = page.height * scale;
  const context = enlarged.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(page, 0, 0, enlarged.width, enlarged.height);
  return enlarged;
}

function release(canvas) {
  if (canvas) canvas.width = canvas.height = 0;
}

export async function readBirthPage(file, { signal, onProgress, turns } = {}) {
  signal?.throwIfAborted();
  const reader = createPhotoOcrReader();
  let page, scan, cancel, timer, ended = false;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => reject(new Error("Reading the certificate took too long.")), 45_000);
  });

  async function read() {
    page = await openPagePhoto(file);
    if (ended) return release(page);
    const oriented = await orientPhoto(page, reader, signal, turns);
    page = oriented.canvas;
    if (ended) return release(page);
    const { width, height } = page;
    const scale = Math.max(1, Math.min(3, Math.floor(1600 / Math.max(width, height))));
    scan = readingCanvas(page, scale);
    const worker = await reader.prepare(({ status, progress }) => {
      if (!ended && status === "recognizing text" && Number.isFinite(progress)) onProgress?.({ status, progress });
    });
    if (ended) return;
    const { data } = await worker.recognize(scan, {}, { text: true, blocks: true });
    if (ended) return;
    const words = recognizedWords(data, 1);
    if (words.length > MAX_PHOTO_TOKENS) throw new RangeError("Too much text to compare automatically.");
    if (scale !== 1) {
      for (const word of words) {
        const { x0, y0, x1, y1 } = word.bbox;
        word.bbox = { x0: x0 / scale, y0: y0 / scale, x1: x1 / scale, y1: y1 / scale };
      }
    }
    return { width, height, words, turns: oriented.turns, preview: oriented.turns ? await photoBlob(page) : file };
  }

  try {
    return await Promise.race([read(), stopped]);
  } finally {
    ended = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    reader.dispose();
    if (scan !== page) release(scan);
    release(page);
  }
}

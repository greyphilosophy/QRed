import { createRequire } from "node:module";
import { dirname } from "node:path";
import { createWorker } from "tesseract.js";
import { createPhotoOcrReader } from "../photoOcr.js";
import { preparePhotoReadingPixels } from "../photoReadingPixels.js";
import { adaptCanvasOcrWorker } from "./sealingOcrTrace.js";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { vi } from "vitest";

export function offlineReader() {
  vi.stubGlobal("ImageData", ImageData);
  const langPath = dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  return createPhotoOcrReader(async (language, mode) =>
    adaptCanvasOcrWorker(await createWorker(language, mode, { langPath, cacheMethod: "none" })), source => {
    const copy = source.getContext("2d").getImageData(0, 0, source.width, source.height);
    const { image, codes, corners } = preparePhotoReadingPixels(copy);
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    return { canvas, codes, corners };
  });
}

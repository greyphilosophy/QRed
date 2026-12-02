import { locatePaper, pageHomography } from "./pageAlignedScan.js";
import { curvedPaperMapping } from "./curvedPaper.js";
import { estimatePaperColor } from "./paperColor.js";

const interrupted = () => ({ status: "interrupted", reason: "deadline" });

// Keep measured geometry inside one frozen-photo request. Readers receive
// this object explicitly; camera frames and later photographs cannot inherit
// a previous page outline or a budget-limited negative result.
export function createPhotoScanPreparation(source) {
  let image, paperResult, curvedResult;
  const valid = () => Number.isInteger(source?.width) && Number.isInteger(source?.height)
    && source.width >= 160 && source.height >= 160 && source.width * source.height <= 80_000_000
    && source.data?.length === source.width * source.height * 4;

  const paper = (shouldContinue = () => true) => {
    if (!shouldContinue()) return interrupted();
    if (paperResult) return paperResult;
    if (!valid()) return (paperResult = { status: "unavailable", reason: "invalid-image" });
    if (!image) {
      // Native ImageData dimensions are prototype getters. Preserve the
      // source pixels and PDF crop fields while materializing those getters.
      image = { ...source, data: source.data, width: source.width, height: source.height };
      if (!image.bounds) {
        const paperColor = estimatePaperColor(image);
        if (paperColor[0] !== 1 || paperColor[2] !== 1) image = { ...image, paperColor };
      }
    }
    if (!shouldContinue()) return interrupted();
    // locatePaper currently completes synchronously once started. Its
    // completed negative is reusable even if that work used the allowance.
    const quad = locatePaper(image), mapping = quad && pageHomography(quad);
    paperResult = { status: mapping ? "ready" : "unavailable",
      reason: mapping ? "paper-found" : "no-page", image, quad, mapping };
    return paperResult;
  };

  const curved = (shouldContinue = () => true) => {
    if (!shouldContinue()) return interrupted();
    if (curvedResult) return curvedResult;
    if (!valid()) return (curvedResult = { status: "unavailable", reason: "invalid-image" });
    let cancelled = false;
    const continuing = () => {
      cancelled ||= !shouldContinue();
      return !cancelled;
    };
    // Match the established curved-outline reader's raw-pixel observation.
    const mapping = curvedPaperMapping(source, continuing);
    if (cancelled) return interrupted();
    curvedResult = { status: mapping ? "ready" : "unavailable",
      reason: mapping ? "curve-found" : "no-curve", mapping };
    return curvedResult;
  };

  return Object.freeze({ source, paper, curved });
}

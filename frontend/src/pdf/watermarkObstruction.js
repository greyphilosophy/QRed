import { watermarkRegionCoverage } from "./watermarkPlacement.js";

// The sealer retains one original-page analysis while trying different
// payloads/grids. Query actual rectangular footprints, never stamped QR ink.
// Ink coverage catches dense narrow strokes that the broad-graphic risk map
// deliberately discounts. Neither metric is a probability or an ECC budget.
export function summarizeWatermarkObstruction(map, boxes) {
  if (!Array.isArray(boxes) || !boxes.length) throw new Error("Expected watermark boxes");
  return boxes.map(box => watermarkRegionCoverage(map, box));
}

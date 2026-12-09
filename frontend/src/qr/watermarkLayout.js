export const DEFAULT_WATERMARK_MARGIN_POINTS = 54;
export const MIN_WATERMARK_MARGIN_POINTS = 36;
const LEGACY_PAPER_INSET = 0.03;
export const LETTER_PAGE_SIZE = Object.freeze({ width: 612, height: 792 });

// Legacy 3%-inset documents stay readable through an explicit scan fallback.
export function pageWatermarkRegions(count, pageSize = LETTER_PAGE_SIZE,
  { legacy = false, marginPoints = DEFAULT_WATERMARK_MARGIN_POINTS } = {}) {
  const { width, height } = pageSize ?? {};
  if (![DEFAULT_WATERMARK_MARGIN_POINTS, MIN_WATERMARK_MARGIN_POINTS].includes(marginPoints)) {
    throw new Error("Unsupported watermark margin profile.");
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) ||
      width <= marginPoints * 2 || height <= marginPoints * 2) {
    throw new Error("Page is too small for watermark margins.");
  }
  const marginX = legacy ? LEGACY_PAPER_INSET : marginPoints / width;
  const marginY = legacy ? LEGACY_PAPER_INSET : marginPoints / height;
  const innerWidth = 1 - marginX * 2, innerHeight = 1 - marginY * 2;
  if (count === 1) {
    return [{ x: marginX, y: marginY, width: innerWidth, height: innerHeight }];
  }
  if (count !== 4) throw new Error("Page-aligned watermarks use one or four QR symbols.");
  const halfWidth = innerWidth / 2, halfHeight = innerHeight / 2;
  return Array.from({ length: 4 }, (_, i) => ({
    x: marginX + (i % 2) * halfWidth,
    y: marginY + Math.floor(i / 2) * halfHeight,
    width: halfWidth,
    height: halfHeight,
  }));
}

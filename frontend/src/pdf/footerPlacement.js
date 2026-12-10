import { rgb } from "pdf-lib";
import { createQRedQrSymbol } from "../qredQr.js";
import { resolvePageScalingStrategy, applyPageScaling, visiblePageGeometry } from "./pageScaling.js";
import { FOOTER_CAPTION, FOOTER_CAPTION_SIZE, MIN_FOOTER_MODULE_POINTS, planFooterLayout } from "./qrLayout.js";
import { createEntryQrSymbol } from "./navigationQr.js";
import { drawQrSymbol } from "./qrDrawing.js";

const PANEL_PADDING = 10;

export async function placeFooter(pdf, pageIndex, record, policy, font) {
  let page = pdf.getPage(pageIndex);
  const qrValues = record.seals;
  const qrSymbols = qrValues.map(value => createQRedQrSymbol(value));
  const { width, height } = visiblePageGeometry(page);
  const resolvedPageScalingStrategy = resolvePageScalingStrategy(policy.watermark ? "automatic" : policy.mode, width, height);
  const layout = planFooterLayout(width, qrSymbols.length, {
    legal: resolvedPageScalingStrategy === "legal-footer", navigation: pageIndex === 0,
  });
  const minModulePoints = Math.min(...qrSymbols.map(symbol =>
    layout.qrSize / (symbol.modules.size + 8)));
  if (minModulePoints < MIN_FOOTER_MODULE_POINTS) {
    throw new Error(`PDF page ${pageIndex + 1} has too many dense QR seals for a readable footer. Choose a layout with appended seal sheets.`);
  }
  const { footerMargin, footerHeight } = layout;
  page = await applyPageScaling(pdf, pageIndex, page, resolvedPageScalingStrategy, footerHeight);
  page.drawRectangle({ x: footerMargin, y: footerMargin, width: layout.panelWidth, height: layout.panelHeight, color: rgb(1, 1, 1), opacity: 0.94 });
  page.drawText(FOOTER_CAPTION, { ...layout.caption, size: FOOTER_CAPTION_SIZE, font, color: rgb(0.05, 0.12, 0.22) });
  if (layout.entry) drawQrSymbol(page, createEntryQrSymbol(), layout.entry, 0);
  qrSymbols.forEach((symbol, index) => {
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    const x = footerMargin + (layout.qrOffsetX ?? PANEL_PADDING) + (column * (layout.qrSize + layout.gap));
    const y = footerMargin + (layout.qrOffsetY ?? PANEL_PADDING) + ((layout.rows - row - 1) * (layout.qrSize + layout.gap));
    const box = { x, y, width: layout.qrSize, height: layout.qrSize };
    page.drawRectangle({ ...box, color: rgb(1, 1, 1) });
    drawQrSymbol(page, symbol, box, 0);
  });
}

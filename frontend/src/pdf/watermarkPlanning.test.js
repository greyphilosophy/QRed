import { PDFDocument, rgb } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrSymbol } from "../qredQr.js";
import { analyzePdfWatermarkPage, findEntryForWatermark, findEntryPlacement, planPdfWatermarks } from "./watermark.js";
import { createWatermarkPlanningContext } from "./watermarkPlanning.js";
import { summarizeWatermarkObstruction } from "./watermarkObstruction.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";
import { planWatermarks } from "./watermarkPlacement.js";

// Keep real PDF parsing and rasterization. Instrument only operation counts
// and a cancellation boundary after the actual source raster has been read.
const hooks = vi.hoisted(() => ({ afterRender: null, afterPlan: null }));
vi.mock("./readPdfText.js", async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    withPdfDocument: vi.fn(actual.withPdfDocument),
    renderPdfPage: vi.fn(async (...args) => {
      const image = await actual.renderPdfPage(...args);
      hooks.afterRender?.(image);
      return image;
    }),
  };
});
vi.mock("./watermarkPlacement.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, planWatermarks: vi.fn((...args) => {
    const boxes = actual.planWatermarks(...args);
    hooks.afterPlan?.(boxes, args);
    return boxes;
  }) };
});

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
async function source(graphics) {
  const pdf = await PDFDocument.create();
  for (const graphic of graphics) {
    const page = pdf.addPage([612, 792]);
    if (graphic) page.drawRectangle({ ...graphic, color: rgb(0, 0, 0) });
  }
  return new Blob([await pdf.save()], { type: "application/pdf" });
}
async function records(count) {
  return Promise.all(Array.from({ length: count }, (_, index) => createQRedSeals({
    ...keys, content: `Fictional planning page ${index + 1}.`,
    timestamp: "2026-12-01T00:00:00Z",
    pageContext: { pageNumber: index + 1, pageCount: count, documentRoot: "ab".repeat(32) },
  })));
}
const graphic = { x: 70, y: 620, width: 100, height: 80 };
const quadrantCoverage = map => summarizeWatermarkObstruction(map, [
  { x: 0, y: 396, width: 306, height: 396 },
  { x: 306, y: 396, width: 306, height: 396 },
  { x: 0, y: 0, width: 306, height: 396 },
  { x: 306, y: 0, width: 306, height: 396 },
]);
const renderedPages = () => vi.mocked(renderPdfPage).mock.calls.map(call => call[1]);

beforeEach(() => {
  hooks.afterRender = null;
  hooks.afterPlan = null;
  vi.clearAllMocks();
});

describe("per-sealing original-page planning context", () => {
  it("reuses the exact original analysis and prevents cross-source reuse before opening another PDF", async () => {
    const first = await source([graphic]);
    const second = await source([{ ...graphic, x: 400 }]);
    const planningContext = createWatermarkPlanningContext(first);
    const analysis = await analyzePdfWatermarkPage(first, 0, { planningContext });
    const originalCoverage = quadrantCoverage(analysis);
    expect(originalCoverage[0].inkCoverage).toBeGreaterThan(0.06);
    expect(originalCoverage[1].inkCoverage).toBe(0);
    expect(await analyzePdfWatermarkPage(first, 0, { planningContext })).toBe(analysis);
    expect(renderedPages()).toEqual([1]);
    expect(withPdfDocument).toHaveBeenCalledTimes(1);
    await expect(analyzePdfWatermarkPage(second, 0, { planningContext }))
      .rejects.toThrow("another source PDF");
    await expect(planPdfWatermarks(second, await records(1), [0], { planningContext }))
      .rejects.toThrow("another source PDF");
    expect(withPdfDocument).toHaveBeenCalledTimes(1);
    const independent = await analyzePdfWatermarkPage(second, 0,
      { planningContext: createWatermarkPlanningContext(second) });
    expect(independent).not.toBe(analysis);
    expect(quadrantCoverage(independent)[0].inkCoverage).toBe(0);
    expect(quadrantCoverage(independent)[1].inkCoverage).toBeGreaterThan(0.06);
    expect(quadrantCoverage(analysis)).toEqual(originalCoverage);
    expect(analysis).not.toHaveProperty("data");
    expect(analysis).not.toHaveProperty("image");
  });

  it("keeps two recently used page maps and rerenders an evicted page without borrowing another page's map", async () => {
    const file = await source([graphic, { ...graphic, x: 400 }, { ...graphic, y: 100 }]);
    const planningContext = createWatermarkPlanningContext(file);
    const first = await analyzePdfWatermarkPage(file, 0, { planningContext });
    const second = await analyzePdfWatermarkPage(file, 1, { planningContext });
    expect(await analyzePdfWatermarkPage(file, 0, { planningContext })).toBe(first);
    const third = await analyzePdfWatermarkPage(file, 2, { planningContext });
    expect(quadrantCoverage(third)[2].inkCoverage).toBeGreaterThan(0.06);
    expect(await analyzePdfWatermarkPage(file, 0, { planningContext })).toBe(first);
    const secondAgain = await analyzePdfWatermarkPage(file, 1, { planningContext });
    expect(secondAgain).not.toBe(second);
    expect(quadrantCoverage(secondAgain)).toEqual(quadrantCoverage(second));
    expect(renderedPages()).toEqual([1, 2, 3, 2]);
  });

  it("shares a document-wide margin across subset retries without rerendering every source page", async () => {
    const file = await source([graphic, null, { x: 10, y: 200, width: 8, height: 12 }]);
    const pageRecords = await records(3), planningContext = createWatermarkPlanningContext(file);
    const first = await planPdfWatermarks(file, pageRecords, [0], { planningContext });
    expect(first[0]).toMatchObject({ pageAligned: true });
    expect(first[0].boxes[0].x).toBe(36);
    expect(renderedPages()).toEqual([1, 2, 3, 1]);
    vi.mocked(renderPdfPage).mockClear();
    const retried = await planPdfWatermarks(file, pageRecords, [1], { planningContext });
    expect(retried[1]).toMatchObject({ pageAligned: true });
    expect(retried[1].boxes[0].x).toBe(36);
    expect(renderedPages()).toEqual([2]);
    expect(planningContext.getAnalysis(0)).toBeUndefined();
  });

  it("considers every page's finders when choosing a single document margin for subset retries", async () => {
    const pageRecords = await records(2);
    const size = createQRedQrSymbol(pageRecords[1].seals[0]).modules.size;
    const logo = { x: 36 + 8 * 540 / size + 1, y: 738 - 8 * 684 / size,
      width: 12, height: 8 * 684 / size };
    const file = await source([null, logo]), planningContext = createWatermarkPlanningContext(file);
    // The conflicting logo is on the page not yet being stamped.
    const [first] = await planPdfWatermarks(file, pageRecords, [0], { planningContext });
    const [, second] = await planPdfWatermarks(file, pageRecords, [1], { planningContext });
    expect([first.boxes[0].x, second.boxes[0].x]).toEqual([36, 36]);
    expect(renderedPages()).toEqual([1, 2, 1, 2]);
    // A conflict on the proposed alternate must veto the switch for both pages.
    const conflict = await source([{ x: 37, y: 660, width: 16, height: 94 }, logo]);
    const layouts = await planPdfWatermarks(conflict, pageRecords);
    expect(layouts.map(layout => layout.boxes[0].x)).toEqual([54, 54]);
  });

  it("keeps both navigation variants clear of a signed finder even when the paper under it is blank", async () => {
    const file = await source([{ x: 54, y: 58, width: 504, height: 4 }]), [record] = await records(1);
    const [layout] = await planPdfWatermarks(file, [record], [0], { errorCorrectionLevel: "H" });
    expect(layout.pageAligned).toBe(true);
    const size = createQRedQrSymbol(record.seals[0], { errorCorrectionLevel: "H" }).modules.size;
    const box = layout.boxes[0], finderLeft = box.x + box.width * (1 - 8 / size);
    const image = await withPdfDocument(file, pdf => renderPdfPage(pdf, 1));
    for (const textOnly of [false, true]) {
      const unprotected = findEntryPlacement(image, { textOnly });
      expect(unprotected.x + unprotected.width).toBeGreaterThan(finderLeft);
      const entry = await findEntryForWatermark(file, layout.boxes, { ...layout, seals: record.seals, textOnly });
      expect(entry.y).toBe(unprotected.y);
      expect(entry.x + entry.width + 8).toBeLessThanOrEqual(finderLeft);
    }
  });

  it("shares compact maps in both directions between analysis and legacy placement", async () => {
    const file = await source([graphic]), pageRecords = await records(1);
    const planningContext = createWatermarkPlanningContext(file);
    const options = { planningContext, omitEntry: true,
      excludedLayouts: [{ pageAligned: true, boxes: [] }] };
    const [layout] = await planPdfWatermarks(file, pageRecords, [0], options);
    expect(layout).toBeTruthy();
    expect(layout.pageAligned).toBeUndefined();
    expect(renderedPages()).toEqual([1]);
    const analysis = await analyzePdfWatermarkPage(file, 0, { planningContext });
    expect(renderedPages()).toEqual([1]);
    expect(quadrantCoverage(analysis)[0].inkCoverage).toBeGreaterThan(0.06);
    const [again] = await planPdfWatermarks(file, pageRecords, [0], options);
    expect(again.boxes).toEqual(layout.boxes);
    expect(await analyzePdfWatermarkPage(file, 0, { planningContext })).toBe(analysis);
    expect(renderedPages()).toEqual([1, 1]);
  });

  it("passes the computed map into a no-entry retry within the same placement call", async () => {
    const file = await source([graphic]), pageRecords = await records(1);
    let entryAttempts = 0;
    // Keep the actual foreground analysis and placement search. Force only
    // the first completed entry-bearing placement to be rejected, exercising
    // the existing no-entry fallback without manufacturing a risk map.
    hooks.afterPlan = (_boxes, args) => {
      if (args[2]) { entryAttempts++; throw new Error("Synthetic entry placement rejection"); }
    };
    const [layout] = await planPdfWatermarks(file, pageRecords, [0],
      { excludedLayouts: [{ pageAligned: true, boxes: [] }] });
    expect(entryAttempts).toBe(1);
    expect(layout).toBeTruthy();
    expect(layout.entry).toBeUndefined();
    const attempts = vi.mocked(planWatermarks).mock.calls;
    expect(attempts).toHaveLength(2);
    const reused = attempts[1][3].analysis;
    expect(reused).toBeTruthy();
    expect(quadrantCoverage(reused)[0].inkCoverage).toBeGreaterThan(0.06);
    expect(renderedPages()).toEqual([1]);
  });

  it("honors cancellation even when the requested map is already cached", async () => {
    const file = await source([graphic]), planningContext = createWatermarkPlanningContext(file);
    await analyzePdfWatermarkPage(file, 0, { planningContext });
    const controller = new AbortController();
    controller.abort(new Error("Cancelled cached analysis"));
    await expect(analyzePdfWatermarkPage(file, 0, { planningContext, signal: controller.signal }))
      .rejects.toThrow("Cancelled cached analysis");
    expect(renderedPages()).toEqual([1]);
    expect(withPdfDocument).toHaveBeenCalledTimes(1);
  });

  it("does not retain incomplete work when cancelled immediately after a real source render", async () => {
    const file = await source([graphic]), planningContext = createWatermarkPlanningContext(file);
    const controller = new AbortController();
    hooks.afterRender = () => controller.abort(new Error("Cancelled after source render"));
    await expect(analyzePdfWatermarkPage(file, 0, { planningContext, signal: controller.signal }))
      .rejects.toThrow("Cancelled after source render");
    expect(planningContext.getAnalysis(0)).toBeUndefined();
    hooks.afterRender = null;
    const analysis = await analyzePdfWatermarkPage(file, 0, { planningContext });
    expect(quadrantCoverage(analysis)[0].inkCoverage).toBeGreaterThan(0.06);
    expect(renderedPages()).toEqual([1, 1]);
  });
});

// Retain only compact measurements during one sealing request. Source rasters
// are deliberately not cached: a document may contain many large pages.
const MAX_ANALYSIS_PAGES = 2;

export function createWatermarkPlanningContext(source) {
  let marginPoints;
  const analyses = new Map();
  return {
    source,
    get marginPoints() { return marginPoints; },
    setMargin(value) { marginPoints = value; },
    getAnalysis(index) {
      const analysis = analyses.get(index);
      if (analysis) { analyses.delete(index); analyses.set(index, analysis); }
      return analysis;
    },
    rememberAnalysis(index, analysis) {
      analyses.delete(index);
      analyses.set(index, analysis);
      while (analyses.size > MAX_ANALYSIS_PAGES) analyses.delete(analyses.keys().next().value);
      return analysis;
    },
  };
}

export function watermarkPlanningContextFor(source, context) {
  if (context && context.source !== source) throw new Error("Watermark analysis belongs to another source PDF.");
  return context;
}

// These are ordinal routing clues, not probabilities of successful decoding.
// Weak or interrupted observations retain the independent recovery fallbacks.
export function assessPageLayout(observation) {
  if (observation?.status === "unavailable") return { decision: "unavailable", reason: "no-page" };
  if (observation?.status !== "ready") return { decision: "uncertain", reason: "inspection-interrupted" };
  if (!observation.candidateCount) return { decision: "uncertain", reason: "no-full-page-grid" };
  return observation.bestScore >= .85
    ? { decision: "promising", reason: "page-patterns" }
    : { decision: "uncertain", reason: "weak-page-patterns" };
}

// Promote only positive observations. The caller retains its established
// fallback order after these short attempts and can resume interrupted work.
export function promotedPhotoMethods({ page, curved, regions, remainingChunks = false } = {}) {
  const methods = [];
  const add = (stage, reason) => {
    if (!methods.some(method => method.stage === stage)) methods.push({ stage, decision: "promising", reason });
  };
  if (remainingChunks) add("watermark-regions", "remaining-chunks");
  if (curved?.preferred) add("curved-page", "curved-outline");
  if (regions?.status === "ready" && regions.regions.length) add("watermark-regions", "compact-regions");
  if (page?.status === "unavailable") add("ordinary-qr", "no-page");
  return methods;
}

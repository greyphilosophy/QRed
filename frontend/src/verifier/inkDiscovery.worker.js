import { INK_DISCOVERY_LIMITS, createInkDiscoveryWorkspace, inspectInkTile } from "./inkDiscovery.js";

let plan, workspace;
self.onmessage = ({ data }) => {
  try {
    if (data?.type === "start") {
      plan = data.plan;
      workspace = createInkDiscoveryWorkspace(data.scratch?.pixels, data.scratch?.dimension);
      self.postMessage({ type: "ready" });
      return;
    }
    if (data?.type !== "tile" || !plan) throw new Error("Invalid inspection request");
    const { image, tile, remainingMs } = data;
    try {
      const allowance = Number.isFinite(remainingMs) ? Math.max(0, Math.min(INK_DISCOVERY_LIMITS.maxMs, remainingMs)) : 0;
      const result = inspectInkTile(image, tile, plan, { deadline: performance.now() + allowance, workspace });
      self.postMessage({ type: "tile", result });
    } finally { image?.data?.fill(0); }
  } catch {
    // No document text, pixels, or browser exception details cross this path.
    self.postMessage({ type: "error" });
  }
};

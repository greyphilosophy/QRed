import { defineConfig } from "vitest/config";

// Deliberately opt-in: default CI must not acquire this experiment's Poppler
// and pypdf runtime dependencies merely because the prototype is checked out.
export default defineConfig({
  test: {
    include: ["scripts/exactPdfReceipt/receipt.acceptance.mjs"],
    minWorkers: 1,
    maxWorkers: 1,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

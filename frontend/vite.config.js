import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolveBuildInfo } from "./scripts/resolveBuildInfo.mjs";
import { browserBundleEvidence, workerBundleEvidence, evidenceEnabled } from "./scripts/bundleEvidence.mjs";

// Embed metadata in the bundle so a cached/offline client reports its own revision.
const { commit: buildId, revisionDate } = resolveBuildInfo();

export default defineConfig({
  plugins: [react(), ...(evidenceEnabled ? [browserBundleEvidence()] : [])],
  ...(evidenceEnabled ? { worker: { plugins: () => [workerBundleEvidence()] } } : {}),
  define: {
    "import.meta.env.QRED_BUILD_ID": JSON.stringify(buildId),
    "import.meta.env.QRED_BUILD_DATE": JSON.stringify(revisionDate),
  },
  // Rendered PDF/QR tests are CPU-heavy; avoid oversubscribing small CI runners.
  test: { maxWorkers: 2, api: false, browser: { enabled: false } },
  // Development tools are not hardened network services. Do not expose them
  // to a LAN or place real signing keys in the project/public directory.
  server: {
    host: "localhost",
    port: 3000,
    cors: false,
    fs: {
      strict: true,
      // Preserve Vite's default deny patterns; extend them to QRed's exports.
      deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**",
        "**/.dev.vars", "**/.dev.vars.*", "**/*.private-key.txt",
        "**/qred-ed25519-private-key*.txt", "**/qred-ml-dsa-44-private-key*.txt", "**/qred-ml-dsa-65-private-key*.txt", "**/test-artifacts/**"],
    },
  },
  preview: { host: "localhost" },
  build: {
    outDir: "build",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        verifier: resolve(import.meta.dirname, "verifier.html"),
        test: resolve(import.meta.dirname, "test.html"),
      },
    },
  },
});

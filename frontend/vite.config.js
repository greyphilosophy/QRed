import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { browserBundleEvidence, workerBundleEvidence, evidenceEnabled } from "./scripts/bundleEvidence.mjs";

// Cloudflare/GitHub builds expose the source revision; local builds use Git.
let buildId = process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA;
if (!buildId) {
  try { buildId = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { buildId = null; }
}

export default defineConfig({
  plugins: [react(), ...(evidenceEnabled ? [browserBundleEvidence()] : [])],
  ...(evidenceEnabled ? { worker: { plugins: () => [workerBundleEvidence()] } } : {}),
  define: { "import.meta.env.QRED_BUILD_ID": JSON.stringify(buildId) },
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
        "**/qred-ed25519-private-key*.txt", "**/test-artifacts/**"],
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

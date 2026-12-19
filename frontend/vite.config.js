import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registryConfig } from "./src/registry/config.js";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { registryIndex } from "./scripts/publicRegistries.mjs";
import { resolveBuildInfo } from "./scripts/resolveBuildInfo.mjs";
import { browserBundleEvidence, workerBundleEvidence, evidenceEnabled } from "./scripts/bundleEvidence.mjs";

// Embed metadata in the bundle so a cached/offline client reports its own revision.
const { commit: buildId, revisionDate } = resolveBuildInfo();

// Record the generated entry and its dependencies, including lazy verification code.
function offlineEntries() {
  return {
    name: "qred-offline-entries", apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "contexts/birth-record-v1.jsonld",
        source: readFileSync(new URL("./src/vc/birthRecordContext.json", import.meta.url)) });
    },
    transformIndexHtml: {
      order: "post",
      handler(_, { chunk, bundle }) {
        if (!chunk || chunk.name === "test") return;
        const paths = new Set();
        function visit(item) {
          if (item?.type !== "chunk" || paths.has(item.fileName)) return;
          paths.add(item.fileName);
          for (const css of item.viteMetadata?.importedCss ?? []) paths.add(css);
          for (const file of [...item.imports, ...item.dynamicImports]) visit(bundle[file]);
        }
        visit(chunk);
        const content = [...paths].sort().map(path => "/" + path).join(" ");
        return [{ tag: "meta", attrs: { name: "qred-offline", content } }];
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), offlineEntries(), ...(evidenceEnabled ? [browserBundleEvidence()] : [])],
  ...(evidenceEnabled ? { worker: { plugins: () => [workerBundleEvidence()] } } : {}),
  define: {
    "import.meta.env.QRED_REGISTRY_PAYLOAD": JSON.stringify(registryConfig &&
      readFileSync(new URL("./public/registry/issuers.jws", import.meta.url), "utf8").split(".")[1]),
    "import.meta.env.QRED_REGISTRY_INDEX": JSON.stringify(JSON.stringify(registryIndex(buildId))),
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
        "**/.dev.vars", "**/.dev.vars.*", "**/*.private-key.txt", "**/*.{sk,key,falcon}",
        "**/qred-ed25519-private-key*.txt", "**/qred-ecdsa-p256-private-key*.txt", "**/qred-ml-dsa-44-private-key*.txt", "**/qred-ml-dsa-65-private-key*.txt",
        "**/qred-falcon-mrm-512-private-key*.txt", "**/qred-falcon-mrm-1024-private-key*.txt", "**/test-artifacts/**"],
    },
  },
  preview: { host: "localhost" },
  build: {
    outDir: "build",
    rollupOptions: {
      output: {
        codeSplitting: { groups: ["dotgov", "fdic", "ror", "vci"].map(name => ({
          name, test: new RegExp("/registry/" + name + "/(?:domains|vci_snapshot)\\.json(?:\\?|$)"),
        })) },
      },
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        verifier: resolve(import.meta.dirname, "verifier.html"),
        test: resolve(import.meta.dirname, "test.html"),
      },
    },
  },
});

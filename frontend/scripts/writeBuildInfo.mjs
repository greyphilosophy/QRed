import { readFileSync, writeFileSync } from "node:fs";
import { loadEnv } from "vite";
import { resolveBuildInfo } from "./resolveBuildInfo.mjs";

const { commit } = resolveBuildInfo();
writeFileSync("build/build-info.json", JSON.stringify({ commit: commit ?? "unknown" }) + "\n");

if (loadEnv("production", process.cwd()).VITE_QRED_CRYPTO_PROFILE === "verify") {
  const path = "build/manifest.json";
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.name = "QRed — Verify Documents";
  manifest.description = "Check Ed25519 QRed seals and PDF receipts in this browser.";
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
}

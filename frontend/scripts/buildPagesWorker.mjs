import { rm } from "node:fs/promises";
import { loadEnv } from "vite";
import { build } from "esbuild";
import { evidenceEnabled, writeBundleEvidence } from "./bundleEvidence.mjs";

const { VITE_QRED_CRYPTO_PROFILE: profile } = loadEnv("production", process.cwd());
if (profile !== undefined && profile !== "standard") {
  await rm("build/_worker.js", { force: true });
  await rm("build/_routes.json", { force: true });
  if (profile !== "restricted" && profile !== "verify") throw new Error("Unknown QRed cryptographic profile");
} else {
  const result = await build({ entryPoints: ["worker/index.js"], bundle: true, format: "esm", platform: "browser",
    target: "es2022", outfile: "build/_worker.js", minify: true, metafile: evidenceEnabled });
  if (evidenceEnabled) {
    const ids = Object.values(result.metafile.outputs).flatMap(output => Object.keys(output.inputs));
    writeBundleEvidence("pages-worker", ids);
  }
}

import { build } from "esbuild";
import { evidenceEnabled, writeBundleEvidence } from "./bundleEvidence.mjs";

const result = await build({ entryPoints: ["worker/index.js"], bundle: true, format: "esm", platform: "browser",
  target: "es2022", outfile: "build/_worker.js", minify: true, metafile: evidenceEnabled });
if (evidenceEnabled) {
  const ids = Object.values(result.metafile.outputs).flatMap(output => Object.keys(output.inputs));
  writeBundleEvidence("pages-worker", ids);
}

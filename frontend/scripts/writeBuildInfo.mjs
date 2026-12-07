import { writeFileSync } from "node:fs";
import { resolveBuildInfo } from "./resolveBuildInfo.mjs";

// Publish only the revision, never the rest of the build environment.
const { commit } = resolveBuildInfo();
writeFileSync("build/build-info.json", JSON.stringify({ commit: commit ?? "unknown" }) + "\n");

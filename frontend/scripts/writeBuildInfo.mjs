import { writeFileSync } from "node:fs";
import { resolveBuildInfo } from "./resolveBuildInfo.mjs";

const { commit } = resolveBuildInfo();
writeFileSync("build/build-info.json", JSON.stringify({ commit: commit ?? "unknown" }) + "\n");

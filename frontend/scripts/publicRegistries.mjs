import { publicRegistryPaths, sources } from "./registryFiles.mjs";
import { registryAudit } from "./registryAudit.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBuildInfo } from "./resolveBuildInfo.mjs";

const frontend = fileURLToPath(new URL("../", import.meta.url));

export { publicRegistryPaths };

export function registryIndex(commit, root = join(frontend, "src")) {
  return {
    schema: 1, commit: commit ?? "unknown",
    audit: registryAudit(),
    sources: sources.map(([id, publisher, scope, names]) => ({
      id, publisher, scope,
      files: names.map(name => {
        const path = "registry/" + id + "/" + name;
        const bytes = readFileSync(join(root, path));
        return { path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
      }),
    })),
  };
}

if (import.meta.main) {
  const root = join(frontend, "build");
  for (const path of ["registry/account-issuers.json", ...publicRegistryPaths]) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(frontend, "src", path), destination);
  }
  const index = registryIndex(resolveBuildInfo().commit, root);
  await writeFile(join(root, "registry/qred-registry.json"), JSON.stringify(index, null, 2) + "\n");
}

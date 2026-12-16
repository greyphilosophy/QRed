import { registryAudit } from "./registryAudit.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBuildInfo } from "./resolveBuildInfo.mjs";

const frontend = fileURLToPath(new URL("../", import.meta.url));

const sources = [
  ["universal-verify", "Universal Verify", "Mobile license issuer certificates", ["trust-list.json", "release.json", "LICENSE.txt"]],
  ["state-mdl", "Issuing jurisdictions", "Mobile license issuer certificates", ["authorities.json"]],
  ["crl", "Issuing jurisdictions", "Mobile license signer certificate revocations", ["lists.json", "release.json"]],
  ["vci", "VCI Directory", "SMART Health Card signing keys", ["vci_snapshot.json", "vci_snapshot.sig", "vci_snapshot.crt", "release.json"]],
  ["dotgov", "CISA", "Government domain registration", ["domains.json", "release.json"]],
  ["ror", "Research Organization Registry", "Organization domains", ["domains.json", "release.json"]],
  ["fdic", "FDIC BankFind", "Bank website hosts", ["domains.json", "release.json"]],
];

export const publicRegistryPaths = sources.flatMap(([id, , , files]) => files.map(name => "registry/" + id + "/" + name));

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

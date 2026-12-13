import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const publicRegistryPaths = [
  "registry/universal-verify/trust-list.json",
  "registry/universal-verify/release.json",
  "registry/universal-verify/LICENSE.txt",
  "registry/state-mdl/authorities.json",
  "registry/fdic/domains.json",
  "registry/fdic/release.json",
  "registry/ror/domains.json",
  "registry/ror/release.json",
  "registry/crl/lists.json",
  "registry/crl/release.json",
  "registry/dotgov/domains.json",
  "registry/dotgov/release.json",
  "registry/vci/vci_snapshot.json",
  "registry/vci/vci_snapshot.sig",
  "registry/vci/vci_snapshot.crt",
  "registry/vci/release.json",
];

if (import.meta.main) {
  const frontend = fileURLToPath(new URL("../", import.meta.url));
  for (const path of ["registry/account-issuers.json", ...publicRegistryPaths]) {
    const destination = join(frontend, "build", path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(frontend, "src", path), destination);
  }
}

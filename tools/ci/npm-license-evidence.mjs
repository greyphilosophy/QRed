// Inventory installed production npm packages and preserve their root notice files.
// This is evidence for a human distribution review, not a bundle SBOM or legal gate.
import { cp, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const [packageDir, outputDir] = process.argv.slice(2);
if (!packageDir || !outputDir) {
  throw new Error("Usage: node tools/ci/npm-license-evidence.mjs <package-dir> <new-output-dir>");
}
const root = resolve(packageDir);
const out = resolve(outputDir);
// Require a fresh output directory: stale evidence must not be mistaken for this run.
await mkdir(out, { recursive: false });
const lockBytes = await readFile(join(root, "package-lock.json"));
const lock = JSON.parse(lockBytes);
if (lock.lockfileVersion !== 3 || !lock.packages || !lock.packages[""]) {
  throw new Error("Expected an npm v3 package lock.");
}
const report = {
  scope: "Installed production npm dependency candidates (not exact shipped modules)",
  lockSha256: createHash("sha256").update(lockBytes).digest("hex"),
  platform: process.platform,
  architecture: process.arch,
  limitations: [
    "Root-level regular license, copyright, copying and notice files only.",
    "Optional packages not installed on this platform are listed separately.",
    "No inference of legal compliance from package license metadata.",
    "No coverage of bundled vendored code, native binaries, fonts, model data, or build-tool-injected code.",
    "Install scripts and project patches are not executed for this evidence run."
  ],
  packages: [],
  optionalNotInstalled: [],
  errors: []
};
const noticePattern = /^(?:licen[cs]es?|copying|copyright|notices?|third[-_ ]party[-_ ](?:licen[cs]es?|notices?))(?:$|[._ -])/i;
const entries = Object.entries(lock.packages).filter(([path, metadata]) => path && !metadata.dev);
entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
for (const [path, metadata] of entries) {
  if (!path.startsWith("node_modules/") || path.split("/").some(part => !part || part === "." || part === "..") || path.includes("\\")) {
    report.errors.push({ path, problem: "Unexpected lockfile package path" });
    continue;
  }
  const location = join(root, path);
  // Only a missing package directory is an acceptable optional omission.
  // An installed directory with a missing/broken manifest is incomplete evidence.
  try {
    if (!(await lstat(location)).isDirectory()) throw new Error("Package path is not a directory");
  } catch (error) {
    if (error.code === "ENOENT" && (metadata.optional || metadata.devOptional)) {
      report.optionalNotInstalled.push({ path, version: metadata.version, license: metadata.license ?? null });
    } else {
      report.errors.push({ path, problem: String(error.message) });
    }
    continue;
  }
  let manifest;
  try {
    const manifestPath = join(location, "package.json");
    if (!(await lstat(manifestPath)).isFile()) throw new Error("Package manifest is not a regular file");
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (!manifest || typeof manifest.name !== "string" || !manifest.name ||
        typeof manifest.version !== "string" || !manifest.version) {
      throw new Error("Invalid package manifest");
    }
  } catch (error) {
    report.errors.push({ path, problem: "Incomplete installed package manifest: " + String(error.message) });
    continue;
  }
  const record = {
    path, name: manifest.name, version: manifest.version,
    declaredLicense: manifest.license ?? null, lockLicense: metadata.license ?? null,
    noticeFiles: [], review: []
  };
  report.packages.push(record);
  if (manifest.version !== metadata.version) {
    report.errors.push({ path, problem: "Installed version differs from lock" });
  }
  if (!manifest.license) record.review.push("No declared license in installed manifest");
  if (metadata.license != null && JSON.stringify(metadata.license) !== JSON.stringify(manifest.license)) {
    record.review.push("Installed and locked license metadata differ");
  }
  const files = (await readdir(location, { withFileTypes: true }))
    .filter(file => file.isFile() && noticePattern.test(file.name))
    .map(file => file.name).sort();
  if (!files.length) record.review.push("No root-level notice file found; inspect upstream and distributed files");
  for (const name of files) {
    const relative = join("notices", path, name);
    const target = join(out, relative);
    await mkdir(resolve(target, ".."), { recursive: true });
    await cp(join(location, name), target, { errorOnExist: true, force: false });
    const bytes = await readFile(target);
    record.noticeFiles.push({ path: relative, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
}
if (!report.packages.length) report.errors.push({ problem: "No installed production dependencies found" });
await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({
  installed: report.packages.length,
  optionalNotInstalled: report.optionalNotInstalled.length,
  needsReview: report.packages.filter(record => record.review.length).length,
  errors: report.errors.length
}));
if (report.errors.length) process.exitCode = 1;

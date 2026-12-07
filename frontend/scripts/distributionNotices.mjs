// Publish reviewed upstream root notice bytes, not reconstructed license text.
// Scope: reviewed package locations associated with the browser and Worker bundles.
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundleEvidenceKinds, validateBundleEvidence } from "./bundleEvidence.mjs";

const frontend = fileURLToPath(new URL("../", import.meta.url));
const filename = "THIRD-PARTY-NOTICES.txt";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const noticePattern = /^(?:licen[cs]es?|copying|copyright|notices?|third[-_ ]party[-_ ](?:licen[cs]es?|notices?))(?:$|[._ -])/i;
const header = "QRed third-party notices\n\n"
  + "Reviewed root notices for packages associated with the browser, Vite workers, Pages Worker and Wrangler Worker bundles.\n"
  + "This is a partial distribution inventory, not a declaration of complete licensing coverage.\n"
  + "Additional component notices accompany OCR and PDF.js assets.\n"
  + "These upstream terms apply to their respective components; QRed's own license is unchanged.\n";

async function regularBytes(path) {
  if (!(await lstat(path)).isFile()) throw Error("Expected regular notice file: " + path);
  const bytes = await readFile(path);
  if (!bytes.length) throw Error("Empty notice file: " + path);
  return bytes;
}

export async function renderNotices(root, reviewed) {
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  const chunks = [Buffer.from(header)];
  const seen = new Set();
  if (!reviewed.length) throw Error("No reviewed notices");
  for (const entry of reviewed) {
    if (!/^node_modules\//.test(entry.location) || entry.location.includes("\\")
        || entry.location.split("/").some(part => !part || part === "." || part === "..")
        || seen.has(entry.location) || !entry.files.length) throw Error("Invalid reviewed notice entry");
    seen.add(entry.location);
    const locked = Object.hasOwn(lock.packages, entry.location) && lock.packages[entry.location];
    const directory = join(root, entry.location);
    const installed = JSON.parse(await regularBytes(join(directory, "package.json")));
    if (!locked || locked.version !== entry.version || installed.version !== entry.version
        || (locked.name ?? entry.location.split("node_modules/").at(-1)) !== entry.name
        || installed.name !== entry.name) throw Error("Review notices for changed package: " + entry.location);
    const actual = (await readdir(directory, { withFileTypes: true }))
      .filter(file => noticePattern.test(file.name)).map(file => file.name).sort();
    const expected = entry.files.map(file => file.file).sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error("Review changed notice file list: " + entry.location);
    for (const item of entry.files) {
      if (!noticePattern.test(item.file) || /[\\/]/.test(item.file)) throw Error("Invalid notice filename");
      const bytes = await regularBytes(join(directory, item.file));
      if (digest(bytes) !== item.sha256) throw Error("Review changed notice bytes: " + entry.location + "/" + item.file);
      chunks.push(Buffer.from("\n========== " + entry.name + " " + entry.version + " (" + entry.location + "/" + item.file + ") ==========\n"), bytes, Buffer.from("\n"));
    }
  }
  return Buffer.concat(chunks);
}

export async function verifyNoticeOutput(root, output, reviewed, reviewedSha256) {
  const expected = await renderNotices(root, reviewed);
  const actual = await regularBytes(join(output, filename));
  if (!actual.equals(expected)) throw Error("Stale or incomplete production third-party notices");
  if (digest(actual) !== reviewedSha256) throw Error("Review changed consolidated notice hash");
}

export function verifyCoveredPackages(reports, reviewed) {
  const covered = new Map(reviewed.map(entry => [entry.location, entry]));
  for (const report of reports) for (const entry of report.packages) {
    const match = covered.get(entry.location);
    if (!match || match.version !== entry.version || match.name !== entry.name) {
      throw Error("Bundle package needs notice review: " + entry.location);
    }
  }
}

// Guard the existing copied notices against omission and unreviewed changes.
// The model's bytes and package metadata establish identity, not its licensing terms.
export async function verifyCopiedComponentNotices(root, output, reviewed) {
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  for (const entry of reviewed.packages) {
    const location = "node_modules/" + entry.name;
    const directory = join(root, location);
    const installed = JSON.parse(await regularBytes(join(directory, "package.json")));
    if (!Object.hasOwn(lock.packages, location) || lock.packages[location].version !== entry.version
        || installed.name !== entry.name || installed.version !== entry.version) {
      throw Error("Review changed copied component: " + entry.name);
    }
    for (const [source, destination, sha256] of entry.files) {
      const expected = await regularBytes(join(directory, source));
      if (digest(expected) !== sha256) throw Error("Review changed component source bytes: " + source);
      const actual = await regularBytes(join(output, destination));
      if (!actual.equals(expected)) throw Error("Missing or stale copied component bytes: " + destination);
    }
  }
  for (const [destination, sha256] of reviewed.generated) {
    if (digest(await regularBytes(join(output, destination))) !== sha256) {
      throw Error("Review changed generated component notice: " + destination);
    }
  }
}

// Pin the complete public copied-component trees, not just their notices.
// Include filenames, lengths and hashes; reject stale or additional files and links.
export async function verifyCopiedComponentTree(directory, expected, additional = []) {
  if (!expected || !Number.isSafeInteger(expected.files) || expected.files < 1
      || !/^[0-9a-f]{64}$/.test(expected.sha256 ?? "")) {
    throw Error("Invalid reviewed component tree");
  }
  const rows = [];
  async function walk(relative) {
    const path = join(directory, relative);
    if (!(await lstat(path)).isDirectory()) throw Error("Expected component directory: " + path);
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = relative ? relative + "/" + entry.name : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const bytes = await regularBytes(join(directory, child));
        rows.push({ path: child, bytes: bytes.length, sha256: digest(bytes) });
      } else throw Error("Unexpected copied component entry: " + child);
    }
  }
  await walk("");
  // A newly published companion notice must match its exact locked source.
  // The previously reviewed tree is still independently checked in full.
  for (const entry of additional) {
    const index = rows.findIndex(row => row.path === entry.path);
    if (index < 0 || rows[index].bytes !== entry.bytes || rows[index].sha256 !== entry.sha256) {
      throw Error("Missing or stale additional component file: " + entry.path);
    }
    rows.splice(index, 1);
  }
  rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const identity = digest(rows.map(row => row.path + "\0" + row.bytes + "\0" + row.sha256 + "\n").join(""));
  if (rows.length !== expected.files || identity !== expected.sha256) {
    throw Error("Review changed copied component tree: " + directory);
  }
}

// The published 6.0.1 webpack sidecar is not included in the original tree pin.
// Preserve and verify it without guessing a raw-byte hash from rendered HTML.
// Once the production artifact supplies that hash, fold it into the tree pin
// and the live notice manifest before merging this increment.
export async function verifyTesseractWorkerNotice(root, output) {
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  const location = "node_modules/tesseract.js";
  const entry = lock.packages[location];
  const installed = JSON.parse(await regularBytes(join(root, location, "package.json")));
  if (entry?.version !== "6.0.1" ||
      entry.integrity !== "sha512-/sPvMvrCtgxnNRCjbTYbr7BRu0yfWDsMZQ2a/T5aN/L1t8wUQN6tTWv6p6FwzpoEBA0jrN2UD2SX4QQFRdoDbA==" ||
      installed.name !== "tesseract.js" || installed.version !== entry.version) {
    throw Error("Review changed Tesseract worker notice package");
  }
  const path = "v1/worker.min.js.LICENSE.txt";
  const source = await regularBytes(join(root, location, "dist/worker.min.js.LICENSE.txt"));
  if (source.length !== 466) throw Error("Review changed Tesseract worker notice size");
  const actual = await regularBytes(join(output, "ocr", path));
  if (!actual.equals(source)) throw Error("Missing or stale Tesseract worker notice");
  return { path, bytes: source.length, sha256: digest(source) };
}

async function verifyAllCopiedComponentTrees(root, output, reviewed) {
  const sidecar = await verifyTesseractWorkerNotice(root, output);
  await verifyCopiedComponentTree(join(output, "ocr"), reviewed.trees?.ocr, [sidecar]);
  await verifyCopiedComponentTree(join(output, "pdfjs"), reviewed.trees?.pdfjs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const reviewed = JSON.parse(await readFile(join(frontend, "scripts/reviewedDistributionNotices.json"), "utf8"));
  const copied = JSON.parse(await readFile(join(frontend, "scripts/reviewedComponentNotices.json"), "utf8"));
  const output = join(frontend, "build");
  if (args.length === 1 && args[0] === "--write") {
    await writeFile(join(output, filename), await renderNotices(frontend, reviewed));
    await verifyNoticeOutput(frontend, output, reviewed, copied.consolidatedSha256);
    await verifyCopiedComponentNotices(frontend, output, copied);
    await verifyAllCopiedComponentTrees(frontend, output, copied);
  } else if (args.length === 1 && args[0] === "--check-ci") {
    await verifyNoticeOutput(frontend, output, reviewed, copied.consolidatedSha256);
    await verifyCopiedComponentNotices(frontend, output, copied);
    await verifyAllCopiedComponentTrees(frontend, output, copied);
    const lockText = await readFile(join(frontend, "package-lock.json"), "utf8");
    const revision = process.env.GITHUB_SHA;
    if (!/^[0-9a-f]{40}$/.test(revision ?? "")) throw Error("Missing CI checkout revision");
    const reports = [];
    for (const kind of bundleEvidenceKinds) {
      const report = JSON.parse(await readFile(join(frontend, "../test-artifacts/bundle-evidence", kind + ".json"), "utf8"));
      validateBundleEvidence(report, kind, lockText, revision);
      reports.push(report);
    }
    verifyCoveredPackages(reports, reviewed);
  } else {
    throw Error("Usage: node scripts/distributionNotices.mjs --write | --check-ci");
  }
}

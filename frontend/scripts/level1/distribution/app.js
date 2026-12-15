import { bytesToHex, strictUtf8 } from "../../../src/byteCodec.js";
import { LocalCryptoUnavailable } from "../../../src/localCryptoError.js";
import { verifyAsync } from "../provider.js";
import { startup } from "../offline/verify.js";
import { matchBrowser } from "../managed/policy.js";
import { requireRelease } from "../managed/floor.js";
import { inspectRelease } from "../managed/statement.js";
import { digest } from "qred:level1-artifact";

const field = name => document.getElementById(name);
const controls = field("controls"), check = field("check"), result = field("result"), save = field("save");
const limits = { record: 4096, request: 4096, signature: 64, distribution: 64,
  launcher: 16 * 1024 * 1024, program: 16 * 1024 * 1024 };
const inputs = Object.keys(limits).map(field);
let revision = 0, current, timer;

class InputError extends Error {}
function requireMatch(condition, message) {
  if (!condition) throw new InputError(message);
}

function trustedRecord(bytes) {
  const message = "Select the current administrator record with a release key fingerprint, minimum release and statement fingerprint.";
  let record, source;
  try {
    source = strictUtf8.decode(bytes);
    record = JSON.parse(source);
  } catch { throw new InputError(message); }
  const hash = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  requireMatch(hash(record?.keyId) && hash(record.statementHash) && Number.isSafeInteger(record.minimum) &&
    record.minimum > 0 && Object.keys(record).length === 3 &&
    JSON.stringify(record) === source.replace(/[ \t\n\r]/g, ""), message);
  return record;
}

async function verifyFiles() {
  const files = inputs.map(input => input.files[0]);
  for (const [i, file] of files.entries()) {
    const limit = limits[inputs[i].id];
    requireMatch(file && file.size > 0 && file.size <= limit && (limit !== 64 || file.size === 64),
      "Check the selected files. Both signatures must be 64 raw bytes each.");
  }
  const bytes = {};
  for (const [i, file] of files.entries()) bytes[inputs[i].id] = new Uint8Array(await file.arrayBuffer());
  const record = trustedRecord(bytes.record);
  const release = await inspectRelease(bytes);
  requireMatch(release.keyId === record.keyId && release.profile.sequence >= record.minimum &&
    release.statementHash === record.statementHash, "This release does not match the administrator’s current record.");
  requireMatch(release.wasm === bytesToHex(digest), "This release needs a different module. Check the approved version.");
  requireMatch(await verifyAsync(bytes.distribution, release.statement, release.publicKey),
    "The distribution signature did not verify. Check that every file belongs to this release.");
  return { release, launcher: bytes.launcher };
}

function discard() {
  revision++;
  clearTimeout(timer);
  current = null;
  result.hidden = field("verified").hidden = save.disabled = true;
  result.dataset.state = "";
  for (const name of ["hash", "title", "detail"]) field(name).textContent = "";
  check.disabled = !inputs.every(input => input.files.length === 1);
}

function reset() {
  for (const input of inputs) input.value = "";
  discard();
}

function stop() {
  reset();
  controls.disabled = true;
  field("status").dataset.state = "stopped";
  field("status").textContent = "Checking stopped. Confirm the current release, environment, browser storage and clock with your administrator before reopening a trusted checker.";
}

function show(state, title, detail) {
  result.dataset.state = state;
  field("title").textContent = title;
  field("detail").textContent = detail;
  result.hidden = false;
}

function eligible(profile) {
  return matchBrowser(profile, navigator.userAgent, Date.now());
}

async function confirm({ release }, install) {
  const { profile, keyId, approvalHash, statementHash } = release;
  if (!eligible(profile)) throw new InputError("The browser, OS family or time window does not match this release.");
  await requireRelease(keyId, profile.sequence, approvalHash, install, statementHash);
  if (!eligible(profile)) throw new InputError("The release is no longer current.");
}

async function recheck() {
  const item = current;
  if (!item) return false;
  try {
    await confirm(item, false);
    return current === item;
  } catch {
    if (current === item) stop();
    return false;
  }
}

function monitor(profile) {
  timer = setTimeout(async () => {
    if (await recheck()) monitor(profile);
  }, Math.min(30000, Math.max(0, profile.expires - Date.now())));
}

controls.addEventListener("change", discard);
controls.addEventListener("input", discard);
field("clear").addEventListener("click", reset);
window.addEventListener("pagehide", reset);
window.addEventListener("pageshow", recheck);
document.addEventListener("visibilitychange", () => { if (!document.hidden) recheck(); });

check.addEventListener("click", async () => {
  discard();
  const run = revision;
  controls.disabled = true;
  show("checking", "Checking locally…", "Verifying the files against your record.");
  try {
    const item = await verifyFiles();
    if (run !== revision) return;
    try { await confirm(item, true); }
    catch (error) {
      if (error instanceof InputError) throw error;
      return stop();
    }
    if (run !== revision) return;
    current = item;
    const { profile, launcherHash } = item.release;
    show("verified", "Release files verified", [profile.basis, "Release " + profile.sequence,
      profile.browser + " " + profile.major, profile.system + " " + profile.systemVersion, profile.hardware,
      "Review " + profile.review, "Expires " + new Date(profile.expires).toISOString()].join(" · "));
    field("hash").textContent = launcherHash;
    field("verified").hidden = save.disabled = false;
    monitor(profile);
  } catch (error) {
    if (error instanceof LocalCryptoUnavailable) return stop();
    if (run === revision) show("failed", "Release unconfirmed",
      error instanceof InputError ? error.message : "Check the launcher, component, release request and signatures. Keep these files closed.");
  } finally {
    if (field("status").dataset.state === "ready") controls.disabled = false;
  }
});

save.addEventListener("click", async () => {
  if (!await recheck()) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([current.launcher], { type: "application/octet-stream" }));
  link.download = "QRed-Review.html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

reset();
startup().then(() => {
  field("status").dataset.state = "ready";
  field("status").textContent = "Ready offline · Ed25519 and SHA-256 startup checks passed";
  controls.disabled = false;
}).catch(stop);

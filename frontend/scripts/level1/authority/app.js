import { bytesEqual, bytesToHex, encodeBase64Url, strictUtf8 } from "../../../src/byteCodec.js";
import { decodeFixedBase64 } from "../../../src/attestation.js";
import { LocalCryptoUnavailable } from "../../../src/localCryptoError.js";
import { releaseOperation, sha256, verifyAsync } from "../provider.js";
import { serviceError } from "../services.js";
import { startup } from "../offline/verify.js";
import { requireRelease } from "../managed/floor.js";
import { personalize } from "../managed/template.js";
import { identifyRelease, inspectRelease } from "../managed/statement.js";

const field = name => document.getElementById(name);
const controls = field("controls"), mode = field("mode"), status = field("status");
const urls = [];
let revision = 0, pending, expiry;

class SelectionError extends Error {}
function requireInput(condition, message) {
  if (!condition) throw new SelectionError(message);
}

function clearOutput() {
  clearTimeout(expiry);
  field("secret").textContent = "";
  field("reveal").hidden = true;
  field("reveal").open = false;
  field("message").textContent = "";
  field("downloads").replaceChildren();
  field("output").hidden = true;
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
}
function clearCode() {
  field("unlockCode").value = "";
}
function invalidate() {
  revision++;
  pending = null;
  clearOutput();
  clearCode();
  field("summary").hidden = true;
  field("summary").textContent = "";
  field("vault").value = "";
  field("unlock").hidden = mode.value === "approve";
}
function reset() {
  invalidate();
  for (const input of controls.querySelectorAll("input")) input.value = "";
  const approval = mode.value === "approve";
  field("enrollment").hidden = approval;
  field("release").hidden = !approval;
  field("imported").hidden = mode.value !== "protect";
  field("protected").hidden = !approval;
  field("operation").textContent = approval ? "Authorize this release" : "Create a random unlock code";
  field("run").textContent = approval ? "Sign this release" : "Prepare encrypted key";
}
function stop() {
  reset();
  status.dataset.state = "stopped";
  status.textContent = "Stopped. Check the key, unlock code, storage and module. Reopen a trusted copy to retry.";
  controls.disabled = true;
}
function save(name, data, label) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
  urls.push(link.href);
  link.download = name;
  link.textContent = label;
  field("downloads").append(link);
}
async function selected(id, limit) {
  const file = field(id).files[0];
  requireInput(file && file.size > 0 && file.size <= limit, "Select all required files in the expected format.");
  return new Uint8Array(await file.arrayBuffer());
}
async function keyInput(id) {
  const bytes = await selected(id, 128);
  try { return decodeFixedBase64(strictUtf8.decode(bytes).trim(), 32); }
  finally { bytes.fill(0); }
}
function inTime(profile) {
  const now = Date.now();
  requireInput(Number.isSafeInteger(now) && now >= profile.issued && now < profile.expires,
    "The approval is outside its review window. Check the clock and request.");
}

async function compare(current) {
  const [request, launcher, program, metadata, template] = await Promise.all([
    selected("request", 4096), selected("launcher", 16 << 20), selected("program", 16 << 20), selected("build", 512 << 10),
    selected("template", 16 << 20),
  ]);
  const build = JSON.parse(strictUtf8.decode(metadata));
  const inputs = { request, launcher, program };
  const target = await identifyRelease(inputs);
  const { profile, commit, hash, wasm, launcherHash, keyId } = target;
  inTime(profile);
  const previous = field("previous").value;
  requireInput(/^(0|[1-9][0-9]*)$/.test(previous) && Number(previous) < profile.sequence,
    "Choose a release newer than the last issued number.");
  const expected = await personalize(template, build, profile);
  requireInput(bytesEqual(launcher, expected.launcher) && bytesEqual(request, expected.request),
    "The independent build record does not match. Stop and check the source and release files.");
  if (!current()) return;
  field("summary").textContent = [
    "Release " + profile.sequence + " · " + profile.basis + " · " + profile.review,
    [profile.browser, profile.major, profile.system, profile.systemVersion, profile.hardware].join(" "),
    "Expires " + new Date(profile.expires).toISOString(), "Commit " + commit,
    "Release key SHA-256 " + keyId, "Launcher SHA-256 " + launcherHash, "Component SHA-256 " + hash,
    "Wasm SHA-256 " + wasm,
  ].join("\n");
  pending = { inputs, target };
  field("summary").hidden = field("unlock").hidden = false;
}

async function enroll(current) {
  const imported = mode.value === "protect";
  const expected = imported ? await keyInput("public") : null;
  const seed = imported ? await keyInput("seed") : new Uint8Array();
  let protectedKey;
  try {
    if (!current()) return;
    protectedKey = await releaseOperation(imported ? "protect" : "enroll", undefined, seed);
  } finally {
    seed.fill(0);
    field("seed").value = "";
  }
  const { vault, secretKey } = protectedKey;
  try {
    if (!current()) return;
    const key = vault.slice(8, 40);
    requireInput(!expected || bytesEqual(expected, key), "The public key does not match the seed. No key was saved.");
    const id = bytesToHex(await sha256(key));
    if (!current()) return;
    reset();
    field("done").textContent = "Encrypted key ready";
    field("instructions").textContent = "Save both files and store the unlock code separately. Check your backup. Public key SHA-256 " + id;
    field("secret").textContent = encodeBase64Url(secretKey);
    field("reveal").hidden = false;
    save("release-key.qkey", vault, "Save encrypted key");
    save("release-public.txt", encodeBase64Url(key) + "\n", "Save public key");
    field("output").hidden = false;
    expiry = setTimeout(reset, 300000);
  } finally { secretKey.fill(0); }
}

async function approve(wrappingKey, current) {
  requireInput(pending, "Compare the release files again.");
  const { inputs, target } = pending;
  const { profile, keyId, publicKey } = target;
  const vault = await selected("vault", 100);
  requireInput(vault.length === 100 && bytesEqual(vault.subarray(8, 40), publicKey),
    "Choose the encrypted release key matching this review.");
  inTime(profile);
  if (!current()) return;
  const signature = await releaseOperation("approve", wrappingKey, inputs.request, vault);
  const { statement, approvalHash, statementHash } = await inspectRelease({ ...inputs, signature });
  if (!current()) return;
  inTime(profile);
  const distribution = await releaseOperation("approve", wrappingKey, statement, vault);
  if (!await verifyAsync(distribution, statement, publicKey)) throw serviceError();
  if (!current()) return;
  inTime(profile);
  try { await requireRelease("authority/" + keyId, profile.sequence, approvalHash, true, statementHash); }
  catch { throw serviceError(); }
  if (!current()) return;
  inTime(profile);
  reset();
  field("done").textContent = "Release " + profile.sequence + " signed";
  field("instructions").textContent = "Save the signatures and statement. Send the current administrator record through an independent authenticated channel. Statement SHA-256 " + statementHash;
  save("approval.sig", signature, "Save request signature");
  save("distribution.sig", distribution, "Save distribution signature");
  save("QRed-Distribution.txt", statement, "Save distribution statement");
  save("record.json", JSON.stringify({ keyId, minimum: profile.sequence, statementHash }) + "\n", "Save administrator record");
  field("output").hidden = false;
}

async function run(action) {
  if (controls.disabled) return;
  controls.disabled = true;
  clearOutput();
  const id = ++revision;
  const current = () => id === revision;
  status.textContent = "Checking locally…";
  try { await action(current); }
  catch (error) {
    if (error instanceof LocalCryptoUnavailable) return stop();
    if (current()) field("message").textContent = error instanceof SelectionError ? error.message :
      "Check the file formats, public key and build record. No approval was issued.";
  } finally {
    clearCode();
    if (status.dataset.state === "ready") {
      controls.disabled = false;
      status.textContent = "Ready offline · Evaluation only";
    }
  }
}
field("compare").onclick = () => { invalidate(); run(compare); };
field("run").onclick = () => run(async current => {
  if (mode.value !== "approve") return enroll(current);
  const value = field("unlockCode").value;
  clearCode();
  requireInput(/^[a-zA-Z0-9_-]{43}$/.test(value), "Enter the complete unlock code.");
  const wrappingKey = decodeFixedBase64(value, 32);
  try { await approve(wrappingKey, current); }
  finally { wrappingKey.fill(0); }
});
field("release").oninput = invalidate;
field("enrollment").oninput = invalidate;
field("unlock").oninput = clearOutput;
mode.onchange = reset;
field("reset").onclick = reset;
window.addEventListener("pagehide", reset);
reset();
startup().then(() => {
  status.dataset.state = "ready";
  status.textContent = "Ready offline · Evaluation only";
  controls.disabled = false;
}).catch(stop);

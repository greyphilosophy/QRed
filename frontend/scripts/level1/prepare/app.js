import { checkProfile, matchBrowser } from "../managed/policy.js";
import { personalize } from "../managed/template.js";

const field = id => document.getElementById(id);
const form = field("release"), controls = field("controls");
const value = id => field(id).value.trim();
const text = bytes => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const utc = n => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000 ? new Date(n).toISOString() : "Invalid";
const number = id => /^[1-9]\d*$/.test(value(id)) ? Number(value(id)) : NaN;
const urls = [];
let revision = 0;

function state(name, message) {
  field("status").dataset.state = name;
  field("status").textContent = message;
}

function invalidate() {
  revision++;
  for (const link of field("files").querySelectorAll("a")) link.removeAttribute("href");
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  field("files").hidden = true;
  field("summary").textContent = "";
  controls.disabled = false;
  field("dates").textContent = utc(number("issued")) + " to " + utc(number("expires"));
  state("idle", "Check all fields before preparing the unsigned release.");
}

function reset() {
  form.reset();
  const now = Date.now();
  field("issued").value = now;
  field("expires").value = now + 86400000;
  const agent = navigator.userAgent;
  for (const [, version] of agent.matchAll(/(?:Chrome|Edg|Firefox|Version)\/(\d+)\./g)) {
    for (const { value: browser } of field("browser").options) {
      for (const { value: system } of field("system").options) {
        const hint = { basis: "lab", browser, major: Number(version), system, issued: now, expires: now + 86400000 };
        if (!matchBrowser(hint, agent, now)) continue;
        field("browser").value = browser;
        field("major").value = version;
        field("system").value = system;
      }
    }
  }
  invalidate();
}

function offer(id, data) {
  const url = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
  urls.push(url);
  field(id).href = url;
}

async function prepare(event) {
  event.preventDefault();
  invalidate();
  const run = revision;
  const files = ["template", "build", "key"].map(id => field(id).files[0]);
  if (files.some((file, index) => !file || !file.size || file.size > [16 << 20, 512 << 10, 128][index])) {
    return state("failed", "Select the template, trusted build record and release public key.");
  }
  if (!/^release-public(?: \(\d+\))?\.txt$/i.test(files[2].name)) {
    return state("failed", "Choose release-public.txt from the release authority. Never choose a private key.");
  }
  controls.disabled = true;
  state("checking", "Checking the template and target locally…");
  let failure = "Check the public key format, target details, release number and time window.";
  try {
    const [template, record, key] = await Promise.all(files.map(async file => new Uint8Array(await file.arrayBuffer())));
    if (run !== revision) return;
    const profile = checkProfile({
      basis: value("basis"), browser: value("browser"), major: number("major"),
      system: value("system"), systemVersion: value("systemVersion"), hardware: value("hardware"),
      review: value("review"), releaseKey: text(key).trim(), sequence: number("sequence"),
      issued: number("issued"), expires: number("expires"),
    });
    if (profile.expires <= Date.now()) throw new Error();
    failure = "Cannot match the template and build record. Check their independent source and the selected review basis.";
    const { launcher, request, metadata } = await personalize(template, JSON.parse(text(record)), profile);
    if (run !== revision) return;
    offer("saveLauncher", launcher);
    offer("saveRequest", request);
    offer("saveBuild", JSON.stringify(metadata, null, 2) + "\n");
    field("summary").textContent = "Release " + profile.sequence + " · " + profile.basis +
      "\nCommit " + metadata.commit + "\nLauncher SHA-256 " + metadata.hashes.html;
    field("files").hidden = false;
    state("ready", "Unsigned files ready. Review them before signing.");
  } catch {
    if (run !== revision) return;
    invalidate();
    state("failed", failure);
  } finally {
    if (run === revision) controls.disabled = false;
  }
}

form.addEventListener("submit", prepare);
form.addEventListener("input", invalidate);
form.addEventListener("change", invalidate);
field("clear").addEventListener("click", reset);
window.addEventListener("pagehide", reset);
reset();

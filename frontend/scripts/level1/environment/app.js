import { readEvidence, assess, confirmations, portConfirmations } from "./review.js";

const field = id => document.getElementById(id);
const checks = {
  timeWindow: "Startup and current time within the release window",
  browserAndOS: "Browser family, major version and OS family",
  statementPin: "Distribution statement against the administrator’s record",
  keyPin: "Release key against the administrator’s record",
  releaseFloor: "Minimum release",
  browserBuild: "Exposed browser version against inventory",
  osRelease: "OS release",
  hardwareModel: "Hardware model",
  wasmEngine: "Wasm engine",
};
const messages = {
  "lab-only": "Lab evidence only. This profile cannot qualify an installation.",
  gaps: "Evidence gaps remain. Check the fields below and the inventory record.",
  "awaiting-independent-review": "Recorded checks match. An independent decision is still required.",
};
let current, expiryTimer, revision = 0;
const form = field("inventory");

function clear() {
  clearTimeout(expiryTimer);
  current = undefined;
  revision++;
  form.reset();
  field("assessment").hidden = true;
  field("target").textContent = "";
  field("notice").textContent = "Select all three files from one managed review.";
  field("summary").textContent = "";
  field("findings").replaceChildren();
}

function display() {
  const report = assess(current, Object.fromEntries(new FormData(form)), navigator.userAgent, Date.now());
  clearTimeout(expiryTimer);
  const remaining = current.profile.expires - Date.now();
  if (remaining > 0) expiryTimer = setTimeout(display, Math.min(remaining, 2147483647));
  const gaps = Object.entries(report.checks).filter(([, ok]) => !ok).map(([key]) => checks[key]);
  const missing = Object.values(report.attestations).filter(ok => !ok).length;
  if (missing) gaps.push(missing + " unconfirmed operator checks");
  field("summary").textContent = messages[report.status];
  field("summary").dataset.state = report.status;
  field("findings").replaceChildren(...gaps.map(text => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
  return report;
}

async function open() {
  clear();
  const run = revision;
  const [request, statement, startup] = inputs.map(input => input.files[0]);
  if (!request || !statement || !startup) return;
  try {
    if (request.size > 4096 || statement.size > 4096 || startup.size > 32768) throw new Error();
    const bytes = async file => new Uint8Array(await file.arrayBuffer());
    const evidence = await readEvidence(await bytes(request), await bytes(statement), await bytes(startup));
    if (run !== revision) return;
    current = evidence;
    const p = current.profile;
    field("target").textContent = [p.basis, "Release " + p.sequence, p.browser + " " + p.major, p.system + " " +
      p.systemVersion, p.hardware, "Expires " + new Date(p.expires).toISOString()].join(" · ");
    field("notice").textContent = "Release details and startup checks agree. Confirm the source independently.";
    field("port").hidden = p.basis !== "port-candidate";
    field("assessment").hidden = false;
    display();
  } catch {
    if (run === revision) {
      clear();
      field("notice").textContent = "Cannot reconcile these files. Use the original release files and a fresh managed startup report.";
    }
  }
}

function addChecks(id, options) {
  for (const [name, text] of Object.entries(options)) {
    const label = document.createElement("label"), input = document.createElement("input");
    input.type = "checkbox";
    input.name = name;
    label.append(input, text);
    field(id).append(label);
  }
}
addChecks("controls", confirmations);
addChecks("port", portConfirmations);
const inputs = ["request", "statement", "startup"].map(field);
for (const input of inputs) input.addEventListener("change", open);
form.addEventListener("input", () => { if (current) display(); });
form.addEventListener("submit", event => event.preventDefault());
function reset() {
  for (const input of inputs) input.value = "";
  clear();
}
field("clear").addEventListener("click", reset);
window.addEventListener("pagehide", reset);
window.addEventListener("pageshow", () => { if (current) display(); });
document.addEventListener("visibilitychange", () => { if (current && !document.hidden) display(); });
field("save").addEventListener("click", () => {
  if (!current) return;
  const report = display();
  const link = document.createElement("a");
  link.download = "QRed-environment.json";
  link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
reset();

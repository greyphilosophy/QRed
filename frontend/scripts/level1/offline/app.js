import { evaluate, InputError, startup } from "./verify.js";
import { LocalCryptoUnavailable } from "../../../src/localCryptoError.js";
import { observeApprovals } from "../provider.js";
import { digest } from "qred:level1-artifact";
import { bytesToHex } from "../../../src/byteCodec.js";

const element = id => document.getElementById(id);
const status = element("status"), controls = element("controls"), mode = element("mode");
const file = element("file"), key = element("key"), result = element("result");
const options = {
  pdf: ["Original QRed PDF", "Check the receipt, actual page count, recovered v3 seals and ordered root. Up to 32 MiB and 64 pages."],
  receipt: ["Original QRed PDF", "Checks the v3 receipt signature over the PDF bytes, up to 32 MiB. It does not scan individual page seals."],
  records: ["Seal text file", "Use one decoded v3 record or v5 bundle of up to 64 pages. Save every QRed URL or fragment on its own line in a UTF-8 file, up to 18 MiB."],
  detached: ["Original signed file", "Checks a separate Ed25519 signature over the original file bytes, up to 8 MiB."],
  digest: ["File to hash", "Calculate the SHA-256 digest of any file up to 32 MiB, or compare it with a known digest."],
};
let revision = 0, release;
function discard() {
  revision++;
  result.hidden = true;
  result.dataset.state = "";
  for (const id of ["title", "detail", "hash"]) element(id).textContent = "";
}
function reset() {
  discard();
  for (const id of ["key", "file", "signature", "expected"]) element(id).value = "";
  const [title, scope] = options[mode.value];
  element("fileLabel").textContent = title;
  element("scope").textContent = scope;
  element("issuer").hidden = mode.value === "digest";
  element("compare").hidden = mode.value !== "digest";
  element("detached").hidden = mode.value !== "detached";
  element("check").textContent = mode.value === "digest" ? "Check digest" : "Check signature";
}
function stop() {
  discard();
  status.dataset.state = "stopped";
  status.textContent = "Verification unavailable. Reopen a trusted copy of the verifier in a supported browser. No result was issued.";
  const gate = element("approval");
  if (gate) gate.disabled = true;
  controls.disabled = true;
  element("save").disabled = true;
  reset();
}
function present({ state, title, detail, hash, fingerprint }) {
  result.dataset.state = state;
  element("title").textContent = title;
  element("detail").textContent = detail + (fingerprint ? " Public key SHA-256" : "");
  element("hash").textContent = hash || fingerprint || "";
  result.hidden = false;
}

controls.addEventListener("input", discard);
controls.addEventListener("change", discard);
mode.addEventListener("change", reset);
element("clear").addEventListener("click", reset);
window.addEventListener("pagehide", reset);
element("check").addEventListener("click", async () => {
  discard();
  const run = revision;
  controls.disabled = true;
  present({ state: "checking", title: "Checking locally…", detail: "" });
  try {
    if (release) await release.check();
    const output = await evaluate({ verifyPdf: release?.verifyPdf,
      progress: (number, count) => {
        if (run === revision) element("detail").textContent = "Reading seals on page " + number + " of " + count;
      }, mode: mode.value, file: file.files[0], keyFile: key.files[0],
      expected: element("expected").value, signature: element("signature").value });
    if (release) await release.check();
    if (run === revision) present(output);
  } catch (error) {
    if (error instanceof LocalCryptoUnavailable) stop();
    else if (run === revision) present({ state: "failed", title: "Could not verify",
      detail: error instanceof InputError ? error.message : "Check the file format, contents and completeness." });
  } finally {
    if (status.dataset.state === "ready") controls.disabled = false;
  }
});

export async function prepare(authorize) {
  reset();
  try {
    const approvals = [];
    observeApprovals(record => approvals.push(record));
    try { await startup(); }
    finally { observeApprovals(null); }
    const approvedServices = approvals.map(record => record.service);
    if (approvedServices.join(",") !== "digest,verify,verify") return stop();
    if (authorize) release = await authorize(stop);
    if (release) await release.check();
    const report = { ...(release ? { release: release.evidence } : {}), scope: "QRed offline startup only", validatedDeployment: false,
      module: "Go Cryptographic Module " + approvals[0].version, certificateReference: 5247, wasmSHA256: bytesToHex(digest),
      checkedAtBrowserUTC: new Date().toISOString(), enabled: approvals.every(record => record.enabled),
      enforced: approvals.every(record => record.enforced), approvedServices, sha256ABC: "pass", rfc8032Test1: "pass", changedMessageRejected: true };
    element("save").onclick = async () => {
      if (release) { try { await release.check(); } catch { stop(); return; } }
      const link = document.createElement("a");
      link.download = "QRed-startup.json";
      link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    if (status.dataset.state === "stopped") return;
    status.dataset.state = "ready";
    status.textContent = "Ready offline · Ed25519 and SHA-256 startup checks passed";
    if (release) status.textContent += " · Release signature verified";
    controls.disabled = false;
    element("save").disabled = false;
  } catch { stop(); }
}

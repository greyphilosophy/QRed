import { requireRelease } from "./floor.js";
import { prepare } from "../offline/app.js";
import { matchBrowser, releaseRequest } from "./policy.js";
import { sha256, verifyAsync } from "../provider.js";
import { serviceError } from "../services.js";
import { bytesToHex, strictUtf8, utf8 } from "../../../src/byteCodec.js";
import { decodeFixedBase64 } from "../../../src/attestation.js";
import { profile, hash, commit } from "qred:review";
import { digest } from "qred:level1-artifact";

const field = name => document.getElementById(name);
const active = () => matchBrowser(profile, navigator.userAgent, Date.now());
const request = releaseRequest(profile, commit, hash, bytesToHex(digest));
function requireTarget() {
  if (!active() || field("status").dataset.state === "stopped") throw serviceError();
}

function monitor(check, stop) {
  const poll = async () => {
    try { await check(); }
    catch { stop(); return; }
    setTimeout(poll, Math.min(30000, profile.expires - Date.now()));
  };
  window.addEventListener("pageshow", () => check().catch(stop));
  poll();
}

async function authorize(stop) {
  field("target").textContent = [profile.basis, profile.browser + " " + profile.major,
    profile.system + " " + profile.systemVersion, profile.hardware, "Review " + profile.review,
    "Release " + profile.sequence, "Expires " + new Date(profile.expires).toISOString()].join(" · ");
  requireTarget();
  const publicKey = decodeFixedBase64(profile.releaseKey, 32);
  const keyId = bytesToHex(await sha256(publicKey));
  field("authority").textContent = keyId;
  field("status").textContent = "Confirm the release and target before opening a document.";
  const gate = field("approval"), open = field("open");
  gate.disabled = false;
  gate.onchange = () => {
    open.disabled = !field("program").files.length || !field("approvalSig").files.length;
  };
  await new Promise(resolve => open.addEventListener("click", resolve, { once: true }));
  gate.disabled = true;
  requireTarget();
  const file = field("program").files[0], signature = field("approvalSig").files[0];
  if (!file || file.size > 16 * 1024 * 1024 || !signature || signature.size !== 64) throw serviceError();
  if (!await verifyAsync(new Uint8Array(await signature.arrayBuffer()), utf8.encode(request), publicKey)) throw serviceError();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytesToHex(await sha256(bytes)) !== hash) throw serviceError();
  const approval = bytesToHex(await sha256(utf8.encode(request)));
  const check = async (install = false) => {
    requireTarget();
    try { await requireRelease(keyId, profile.sequence, approval, install); }
    catch { throw serviceError(); }
    requireTarget();
  };
  await check(true);
  const script = document.createElement("script");
  let failed = false;
  const bridge = fn => async (...args) => {
    try {
      requireTarget();
      return await fn(...args);
    } catch {
      failed = true;
      throw serviceError();
    }
  };
  script.provider = Object.freeze({ sha256: bridge(sha256), verifyAsync: bridge(verifyAsync) });
  script.textContent = strictUtf8.decode(bytes);
  document.body.append(script);
  script.remove();
  const verify = script.checkPdf;
  if (typeof verify !== "function") throw serviceError();
  const target = field("target");
  field("status").after(target);
  gate.remove();
  monitor(check, stop);
  return {
    check,
    evidence: { commit, approvalSHA256: approval, releaseKeySHA256: keyId, releaseSHA256: hash, release: profile.sequence, basis: profile.basis,
      review: profile.review, browser: profile.browser, major: profile.major, system: profile.system,
      expires: profile.expires, hardwareAttestedByBrowser: false },
    async verifyPdf(...args) {
      requireTarget();
      try { return await verify(...args); }
      finally {
        requireTarget();
        if (failed) throw serviceError();
      }
    },
  };
}

prepare(authorize);

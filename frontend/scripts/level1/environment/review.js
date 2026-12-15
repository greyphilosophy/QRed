import { matchBrowser, parseRequest } from "../managed/policy.js";

const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  b => b.toString(16).padStart(2, "0")).join("");
const decode = bytes => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const engines = { Chrome: "V8", Edge: "V8", Firefox: "SpiderMonkey", Safari: "JavaScriptCore" };
const knownFields = (record, fields) => Object.entries(fields).every(([name, value]) => record?.[name] === value);

export async function readEvidence(requestBytes, statementBytes, startupBytes) {
  const { profile, commit, hash, wasm } = parseRequest(requestBytes);
  if (!statementBytes.length || statementBytes.length > 4096 ||
      !startupBytes.length || startupBytes.length > 32768) throw new Error("Check file sizes");
  const publicKey = Uint8Array.from(atob(profile.releaseKey.replaceAll("-", "+").replaceAll("_", "/") + "="),
    char => char.charCodeAt(0));
  const approvalSHA256 = await digest(requestBytes), releaseKeySHA256 = await digest(publicKey);
  const statement = decode(statementBytes);
  const { signatureHash, launcherHash } = JSON.parse(statement.split("\n")[1]);
  const canonical = "QRed distribution review v1\n" + JSON.stringify({
    scope: "evaluation-only", keyId: releaseKeySHA256, sequence: profile.sequence, expires: profile.expires,
    approvalHash: approvalSHA256, signatureHash, launcherHash, programHash: hash,
  }) + "\n";
  if (![signatureHash, launcherHash].every(value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)) ||
      statement !== canonical) throw new Error("Inconsistent distribution statement");
  const startup = JSON.parse(decode(startupBytes));
  const time = Date.parse(startup.checkedAtBrowserUTC);
  if (!knownFields(startup.release, { commit, approvalSHA256, releaseKeySHA256, releaseSHA256: hash,
    release: profile.sequence, review: profile.review, basis: profile.basis, browser: profile.browser,
    major: profile.major, system: profile.system, expires: profile.expires, hardwareAttestedByBrowser: false }) ||
    !knownFields(startup, { scope: "QRed offline startup only", validatedDeployment: false,
      module: "Go Cryptographic Module v1.0.1", certificateReference: 5247, wasmSHA256: wasm,
      enabled: true, enforced: true, sha256ABC: "pass", rfc8032Test1: "pass", changedMessageRejected: true }) ||
    JSON.stringify(startup.approvedServices) !== '["digest","verify","verify"]' ||
    !Number.isFinite(time) || new Date(time).toISOString() !== startup.checkedAtBrowserUTC ||
    time < profile.issued || time >= profile.expires) throw new Error("Inconsistent startup evidence");
  return { profile, time, records: { commit, approvalSHA256, releaseKeySHA256, componentSHA256: hash,
    launcherSHA256: launcherHash, statementSHA256: await digest(statementBytes),
    wasmSHA256: wasm, startupSHA256: await digest(startupBytes), startupUTC: startup.checkedAtBrowserUTC } };
}

export const confirmations = {
  inventory: "I compared the exact browser and OS builds on this computer with an independently trusted inventory.",
  controlled: "The administrator authenticated the launcher, release key, clock and minimum release independently.",
  module: "The module source is unchanged and the build follows the module security policy, including §11.1.",
  installation: "The current certificate, startup report and positive and negative PDF tests were checked on this installation.",
};
export const portConfirmations = {
  platform: "The review documents general-purpose hardware and a listed or compatible OS.",
  compatibility: "The user port assessment covers the actual Wasm engine, approved services and risks of this unlisted configuration.",
};

const versionPatterns = {
  Chrome: /\b(?:HeadlessChrome|Chrome)\/([\d.]+)/,
  Edge: /\bEdg\/([\d.]+)/,
  Safari: /\bVersion\/([\d.]+)/,
  Firefox: /\bFirefox\/([\d.]+)/,
};

function browserVersion(profile, agent, inventory) {
  const raw = agent.match(versionPatterns[profile.browser])?.[1];
  if (!raw || !/^\d+(?:\.\d+){1,3}$/.test(raw) || !/^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(inventory)) return false;
  const chromium = profile.browser === "Edge" || profile.browser === "Chrome";
  if (chromium && (inventory.split(".").length !== 4 || inventory.endsWith(".0.0.0"))) return false;
  const exposed = chromium && raw.endsWith(".0.0.0") ? raw.split(".")[0] : raw;
  return inventory === exposed || inventory.startsWith(exposed + ".");
}

export function assess({ profile, time, records }, input, agent, now) {
  const isPort = profile.basis === "port-candidate";
  const checks = {
    timeWindow: Number.isSafeInteger(now) && time <= now && now < profile.expires,
    browserAndOS: matchBrowser(profile, agent, time),
    statementPin: records.statementSHA256 === input.statementHash?.trim().toLowerCase(),
    keyPin: records.releaseKeySHA256 === input.keyId?.trim().toLowerCase(),
    releaseFloor: /^[1-9]\d*$/.test(input.floor) && Number(input.floor) <= profile.sequence,
    browserBuild: browserVersion(profile, agent, input.browserBuild),
    osRelease: input.systemVersion === profile.systemVersion,
    hardwareModel: input.hardware === profile.hardware,
    wasmEngine: input.engine === engines[profile.browser],
  };
  const attestations = Object.fromEntries([...Object.keys(confirmations), ...isPort ? Object.keys(portConfirmations) : []]
    .map(key => [key, input[key] === "on"]));
  const complete = Object.values(checks).every(Boolean) && Object.values(attestations).every(Boolean);
  return {
    scope: "QRed operating environment review only", validatedDeployment: false, deploymentAuthorized: false,
    hardwareAttestedByBrowser: false, startupAuthenticatedByWorksheet: false,
    status: profile.basis === "lab" ? "lab-only" : complete ? "awaiting-independent-review" : "gaps",
    observedUTC: new Date(now).toISOString(), certificateReference: 5247, moduleVersion: "v1.0.1",
    records, target: { basis: profile.basis, sequence: profile.sequence, expires: profile.expires,
      browser: profile.browser, major: profile.major, system: profile.system },
    checks, attestations,
  };
}

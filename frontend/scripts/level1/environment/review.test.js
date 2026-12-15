import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { releaseRequest } from "../managed/policy.js";
import { assess, readEvidence } from "./review.js";

const bytes = value => new TextEncoder().encode(value);
const sha = data => createHash("sha256").update(data).digest("hex");
const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150.0.0.0 Safari/537.36";
const ready = "awaiting-independent-review";

function example(change = {}) {
  const profile = {
    basis: "table3-candidate", browser: "Chrome", major: 150, system: "Windows", systemVersion: "11",
    hardware: "Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4", review: "never-copy-raw-reference",
    releaseKey: "a".repeat(42) + "A", sequence: 3, issued: 100, expires: 200, ...change,
  };
  const commit = "c".repeat(40), hash = "a".repeat(64), wasm = "b".repeat(64);
  const request = bytes(releaseRequest(profile, commit, hash, wasm));
  const startup = {
    release: { commit, approvalSHA256: sha(request), releaseSHA256: hash, review: profile.review,
      releaseKeySHA256: sha(Buffer.from(profile.releaseKey, "base64url")), release: profile.sequence,
      browser: profile.browser, major: profile.major, system: profile.system, basis: profile.basis,
      expires: profile.expires, hardwareAttestedByBrowser: false },
    module: "Go Cryptographic Module v1.0.1", certificateReference: 5247, wasmSHA256: wasm,
    scope: "QRed offline startup only", validatedDeployment: false, enabled: true, enforced: true,
    checkedAtBrowserUTC: new Date(120).toISOString(), approvedServices: ["digest", "verify", "verify"],
    sha256ABC: "pass", rfc8032Test1: "pass", changedMessageRejected: true, extension: "never-copy-extras",
  };
  const statement = bytes("QRed distribution review v1\n" + JSON.stringify({
    scope: "evaluation-only", keyId: startup.release.releaseKeySHA256, sequence: profile.sequence,
    expires: profile.expires, approvalHash: sha(request), signatureHash: "2".repeat(64),
    launcherHash: "9".repeat(64), programHash: hash,
  }) + "\n");
  const input = {
    keyId: startup.release.releaseKeySHA256, statementHash: sha(statement), floor: "2", browserBuild: "150.0.7654.123", systemVersion: profile.systemVersion,
    hardware: profile.hardware, engine: "V8", inventory: "on", controlled: "on", module: "on", installation: "on",
  };
  const read = () => readEvidence(request, statement, bytes(JSON.stringify(startup)));
  return { request, statement, startup, input, read };
}

it("exports only a review record and no raw inventory, even with a matching Table 3 declaration", async () => {
  const { read, input } = example();
  const evidence = await read();
  const result = assess(evidence, input, win, 120);
  expect(result).toMatchObject({ status: ready, validatedDeployment: false, deploymentAuthorized: false,
    hardwareAttestedByBrowser: false, startupAuthenticatedByWorksheet: false });
  for (const field of [win, input.hardware, input.browserBuild, "never-copy", evidence.profile.releaseKey]) {
    expect(JSON.stringify(result)).not.toContain(field);
  }
});

it("does not upgrade a lab profile, even with all operator confirmations", async () => {
  const { read, input } = example({ basis: "lab" });
  expect(assess(await read(), input, win, 150).status).toBe("lab-only");
});

it("requires port evidence for a declared port and checks exposed browser build details", async () => {
  const { read, input } = example({ basis: "port-candidate" });
  const evidence = await read();
  const agent = win.replace("150.0.0.0", input.browserBuild);
  expect(assess(evidence, input, agent, 150).status).toBe("gaps");
  Object.assign(input, { platform: "on", compatibility: "on" });
  expect(assess(evidence, input, agent, 150).status).toBe(ready);
  expect(assess(evidence, input, agent.replace(".123", ".124"), 150).status).toBe("gaps");
  expect(assess(evidence, { ...input, compatibility: "" }, agent, 150).status).toBe("gaps");
});

it("rejects stale sessions, system mismatches, forged inventory details and dropped confirmations", async () => {
  const { read, input } = example();
  const evidence = await read();
  for (const agent of [win + " Edg/150", win.replace("Windows NT", "Linux"), win.replace("150.", "151.")]) {
    expect(assess(evidence, input, agent, 150).status).toBe("gaps");
  }
  for (const now of [119, 200]) expect(assess(evidence, input, win, now).status).toBe("gaps");
  for (const change of [{ floor: "4" }, { floor: "0" }, { keyId: "0".repeat(64) }, { statementHash: "0".repeat(64) }, { hardware: "unknown" },
    { systemVersion: "12" }, { engine: "SpiderMonkey" }, { browserBuild: "150.0.0.0" }, { browserBuild: "150" },
    { inventory: "" }, { module: "" }, { controlled: "" }, { installation: "" }]) {
    expect(assess(evidence, { ...input, ...change }, win, 150).status).toBe("gaps");
  }
});

it.each([
  [{ browser: "Edge", major: 148 }, win + " Edg/148.0.3941.77", "148.0.3941.77", "V8"],
  [{ browser: "Firefox", major: 152 }, "Mozilla/5.0 (Windows NT 10.0) Firefox/152.0", "152.0.1", "SpiderMonkey"],
  [{ browser: "Safari", major: 26, system: "macOS", systemVersion: "26", hardware: "MacBook Air (M2, 2022)" },
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.1 Safari/605.1.15", "26.1", "JavaScriptCore"],
])("compares reported version fields and the inventory engine on %o", async (profile, agent, version, engine) => {
  const { read, input } = example(profile);
  const evidence = await read();
  Object.assign(input, { browserBuild: version, engine });
  expect(assess(evidence, input, agent, 150).status).toBe(ready);
  expect(assess(evidence, { ...input, browserBuild: "1" + version }, agent, 150).status).toBe("gaps");
});

it("checks the public release binding and the startup evidence before considering inventory", async () => {
  const { request, statement, startup } = example();
  const attempt = (delta, data = request) => readEvidence(data, statement, bytes(JSON.stringify({ ...startup, ...delta })));
  for (const name of Object.keys(startup.release)) {
    await expect(attempt({ release: { ...startup.release, [name]: null } })).rejects.toThrow();
  }
  for (const name of Object.keys(startup).filter(name => name !== "extension")) {
    await expect(attempt({ [name]: null })).rejects.toThrow();
  }
  for (const time of [99, 200]) {
    await expect(attempt({ checkedAtBrowserUTC: new Date(time).toISOString() })).rejects.toThrow();
  }
  await expect(attempt({ approvedServices: ["verify", "verify", "digest"] })).rejects.toThrow();
  await expect(attempt({}, new Uint8Array([239, 187, 191, ...request]))).rejects.toThrow();
  await expect(attempt({}, request.slice(0, -1))).rejects.toThrow();
  await expect(readEvidence(request, statement, new Uint8Array(32769))).rejects.toThrow();
  const other = example({ sequence: 4 });
  for (const invalid of [other.statement, statement.slice(0, -1), new Uint8Array(4097)]) {
    await expect(readEvidence(request, invalid, bytes(JSON.stringify(startup)))).rejects.toThrow();
  }
});

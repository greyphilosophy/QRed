import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { execPath } from "node:process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { assets, checkBytes } from "./assets.js";
import { selectProfile } from "./profile.js";

const read = name => readFileSync(new URL("../../" + name, import.meta.url));
const resources = {
  wasm: gunzipSync(read("vendor/go/qred.wasm.gz")),
  worker: Buffer.concat([read("vendor/go/wasm_exec.js"), Buffer.from("\n"), read("scripts/level1/worker.js")]),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("keeps normal sessions independent and never downgrades a locked build, worker or ambiguous request", () => {
  expect(selectProfile(undefined, "?other=1")).toBe("standard");
  expect(selectProfile(undefined, "?crypto=restricted")).toBe("restricted");
  expect(selectProfile("standard", "", true)).toBe("restricted");
  expect(selectProfile("restricted", "")).toBe("restricted");
  expect(selectProfile("restrcted", "")).toBe("blocked");
  for (const query of ["?crypto=", "?crypto=standard", "?crypto=restricted&crypto=restricted"]) {
    expect(selectProfile("restricted", query)).toBe("blocked");
    expect(selectProfile(undefined, query)).toBe("blocked");
  }
});

it.each(assets)("rejects changed or incomplete $kind before creating a worker and stays stopped", async pin => {
  await checkBytes(resources[pin.kind], pin);
  await expect(checkBytes(resources[pin.kind].subarray(1), pin)).rejects.toThrow(/size/);
  vi.stubEnv("VITE_QRED_CRYPTO_PROFILE", "restricted");
  const worker = vi.fn();
  vi.stubGlobal("Worker", worker);
  const fetchResource = vi.fn(path => {
    const asset = assets.find(item => item.path === path);
    const bytes = new Uint8Array(resources[asset.kind]);
    if (asset.kind === pin.kind) bytes[0] ^= 1;
    return new Response(bytes);
  });
  vi.stubGlobal("fetch", fetchResource);
  const provider = await import("../localCrypto.js");
  const { onModuleFailure } = await import("./failure.js");
  const stopped = vi.fn();
  onModuleFailure(stopped);
  await expect(provider.sha256(new Uint8Array())).rejects.toThrow(/unavailable/);
  await expect(provider.keygenAsync()).rejects.toThrow(/unavailable/);
  await expect(provider.signAsync(new Uint8Array(), new Uint8Array(32))).rejects.toThrow(/unavailable/);
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(worker).not.toHaveBeenCalled();
  expect(fetchResource).toHaveBeenCalledTimes(2);
});

it("blocks unsupported services before requesting the module, including imported ML-DSA keys", async () => {
  vi.stubGlobal("location", { search: "?crypto=restricted" });
  const fetchResource = vi.fn();
  vi.stubGlobal("fetch", fetchResource);
  const { requireAccountSigning } = await import("../signingPolicy.js");
  const { decodeSigningKey, generateSigningKeyPair, verifySignature } = await import("../signingKeys.js");
  expect(requireAccountSigning).toThrow(/unavailable/);
  for (const algorithm of ["ML-DSA-44", "ML-DSA-65"]) {
    expect(() => decodeSigningKey("QRed-" + algorithm + "-private:" + "A".repeat(43), "private")).toThrow(/unavailable/);
    await expect(generateSigningKeyPair(algorithm)).rejects.toThrow(/unavailable/);
  }
  const { beginAccountSignIn, checkAccountSignInStatus, finishAccountSignIn, attestPagesWithAccount } = await import("../accountSealing.js");
  const session = { id: "test", secret: "test", provider: "google" };
  await expect(beginAccountSignIn("google", [{}])).rejects.toThrow(/unavailable/);
  await expect(checkAccountSignInStatus("google", session)).rejects.toThrow(/unavailable/);
  await expect(finishAccountSignIn("google", session)).rejects.toThrow(/unavailable/);
  await expect(attestPagesWithAccount("google", [{}], { preparedSession: session })).rejects.toThrow(/unavailable/);
  for (const version of ["6", "7"]) {
    await expect(verifySignature(new Uint8Array(), new Uint8Array(), "", version)).rejects.toThrow(/unavailable/);
  }
  expect(fetchResource).not.toHaveBeenCalled();
});

it("excludes authority routes from a locked Pages build, including settings read from the production env file", ({ onTestFinished }) => {
  const cwd = mkdtempSync(join(tmpdir(), "qred-pages-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "worker"));
  writeFileSync(join(cwd, "worker/index.js"), "export default { fetch() {} };");
  const script = fileURLToPath(new URL("../../scripts/buildPagesWorker.mjs", import.meta.url));
  const build = env => execFileSync(execPath, [script], { cwd, env, stdio: "pipe" });
  build({ VITE_QRED_CRYPTO_PROFILE: "standard" });
  const worker = join(cwd, "build/_worker.js"), routes = join(cwd, "build/_routes.json");
  expect(existsSync(worker)).toBe(true);
  writeFileSync(routes, "{}");
  writeFileSync(join(cwd, ".env.production"), "VITE_QRED_CRYPTO_PROFILE=restricted");
  build({});
  expect(existsSync(worker)).toBe(false);
  expect(existsSync(routes)).toBe(false);
  expect(() => build({ VITE_QRED_CRYPTO_PROFILE: "unknown" })).toThrow();
});

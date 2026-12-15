import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { execPath } from "node:process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { resources as moduleAssets, checkBytes } from "./assets.js";
import { selectProfile } from "./profile.js";

const read = name => readFileSync(new URL("../../" + name, import.meta.url));
const assets = moduleAssets(false);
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

it("binds the verification profile across entry points, worker names and locked builds", () => {
  expect(selectProfile(undefined, "?crypto=verify")).toBe("verify");
  expect(selectProfile("verify", "")).toBe("verify");
  expect(selectProfile("standard", "", "qred-verify")).toBe("verify");
  expect(selectProfile("verify", "", "qred-restricted")).toBe("blocked");
  expect(selectProfile("restricted", "?crypto=verify")).toBe("blocked");
  expect(selectProfile("verify", "?crypto=restricted")).toBe("blocked");
  expect(selectProfile(undefined, "?crypto=verify&crypto=restricted")).toBe("blocked");
});

it("blocks signing and private inputs before file reads, randomness or module requests", async () => {
  vi.stubGlobal("location", { search: "?crypto=verify" });
  const fetchResource = vi.fn(), text = vi.fn(), getRandomValues = vi.fn();
  vi.stubGlobal("fetch", fetchResource);
  const keys = await import("../signingKeys.js");
  const { routeFromHash } = await import("../appNavigation.js");
  const { pins, assets } = await import("./assets.js");
  await checkBytes(gunzipSync(read("vendor/go/verify.wasm.gz")), assets[0]);
  expect(pins.caller["verifyonly.go"]).toBeTruthy();
  expect(pins.caller["private.go"]).toBeUndefined();
  expect(routeFromHash("#/seal")).toBe("home");
  expect(routeFromHash("#/example")).toBe("home");
  expect(routeFromHash("#/check")).toBe("check");
  vi.stubGlobal("crypto", { getRandomValues, subtle: {} });
  for (const name of ["qred-ed25519-private-key.txt", "qred-ed25519-private-key (2).txt", "seed.txt"]) {
    await expect(keys.readVerificationKeyFile({ name, text })).rejects.toThrow(/Verification only/);
  }
  await expect(keys.readSigningKeyFile({ name: "pair.txt", text }, "private")).rejects.toThrow(/Verification only/);
  await expect(keys.generateSigningKeyPair()).rejects.toThrow(/Verification only/);
  await expect(keys.deriveSigningPublicKey("A".repeat(43))).rejects.toThrow(/Verification only/);
  await expect(keys.signLocal(new Uint8Array(), new Uint8Array(32), "3")).rejects.toThrow(/Verification only/);
  expect(text).not.toHaveBeenCalled();
  expect(getRandomValues).not.toHaveBeenCalled();
  expect(fetchResource).not.toHaveBeenCalled();
});

it.each(moduleAssets(true))("standard verification stops on damaged $kind without disabling normal signing", async pin => {
  const code = { ...resources, wasm: gunzipSync(read("vendor/go/verify.wasm.gz")) };
  const fetchResource = vi.fn(path => {
    const asset = moduleAssets(true).find(item => item.path === path);
    const bytes = new Uint8Array(code[asset.kind]);
    if (asset.kind === pin.kind) bytes[0] ^= 1;
    return new Response(bytes);
  });
  vi.stubGlobal("fetch", fetchResource);
  const remove = vi.fn();
  vi.stubGlobal("caches", { keys: async () => ["qred-v7", "unrelated"], open: async () => ({ delete: remove }) });
  const module = await import("./module.js");
  const issuance = await import("../localCrypto.js");
  expect(fetchResource).not.toHaveBeenCalled();
  const message = new Uint8Array([1, 2, 3]);
  await expect(module.sha256(message)).rejects.toThrow(/QRed seal verification unavailable/);
  expect(remove.mock.calls).toEqual([[pin.path]]);
  const { publicKey, secretKey } = await issuance.keygenAsync();
  const signature = await issuance.signAsync(message, secretKey);
  await expect(issuance.verifyAsync(signature, message, publicKey)).resolves.toBe(true);
  await expect(module.verifyAsync(signature, message, publicKey)).rejects.toThrow(/QRed seal verification unavailable/);
  expect(fetchResource.mock.calls.map(([url]) => url)).toEqual(moduleAssets(true).map(asset => asset.path));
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
  build({ VITE_QRED_CRYPTO_PROFILE: "standard" });
  expect(existsSync(worker)).toBe(true);
  build({ VITE_QRED_CRYPTO_PROFILE: "verify" });
  expect(existsSync(worker)).toBe(false);
  expect(() => build({ VITE_QRED_CRYPTO_PROFILE: "unknown" })).toThrow();
});

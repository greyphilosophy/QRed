import { LocalCryptoUnavailable } from "../localCryptoError.js";
import { moduleFailed, stopModule, unavailableMessage } from "./failure.js";
import { invokeWorker, usablePublicKey } from "../../scripts/level1/invoke.js";
import { knownAnswers, serviceError, serviceQueue } from "../../scripts/level1/services.js";
import { assets, checkBytes, checkHash, discardCached } from "./assets.js";
import { profile, publicModule } from "./profile.js";

async function resource(pin) {
  try { return await readResource(pin); }
  catch (error) {
    await discardCached(pin.path).catch(() => {});
    throw error;
  }
}

async function readResource(pin) {
  const response = await fetch(pin.path, { mode: "same-origin", redirect: "error", credentials: "omit",
    referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30000) });
  if (!response.ok || response.redirected || !response.body) throw serviceError();
  const bytes = new Uint8Array(pin.bytes);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally { reader.cancel().catch(() => {}); }
  if (offset !== pin.bytes) throw serviceError();
  return checkBytes(bytes, pin);
}

export function cacheVerificationCode() {
  return Promise.allSettled(assets.map(resource));
}

let ready, started;
const approved = { generate: 0, derive: 0, sign: 0, digest: 0, verify: 0 };

export function moduleEvidence() {
  if (!started || moduleFailed()) throw serviceError();
  return { startupUTC: started, enabled: true, enforced: true, assetDigestsChecked: true,
    ...(publicModule && { moduleRecheckedAssets: true, privateOperations: "disabled" }),
    sha256ABC: "pass", rfc8032Test1: "pass", changedMessageRejected: true,
    approvedRequestsIncludingStartup: { ...approved } };
}

async function initialize() {
  if (profile === "blocked") throw serviceError();
  const [wasm, worker] = await Promise.all(assets.map(resource));
  const invoke = request => {
    if (publicModule && !["digest", "verify"].includes(request.op)) throw serviceError();
    return invokeWorker(request, wasm.buffer, worker, ({ service }) => { approved[service]++; });
  };
  await knownAnswers(message => invoke({ op: "digest", message }),
    (signature, message, key) => invoke({ op: "verify", key, message, signature }));
  if (publicModule) {
    for (const [index, message] of [wasm, worker].entries()) {
      const hash = await invoke({ op: "digest", message });
      checkHash(hash, assets[index]);
    }
  }
  started = new Date().toISOString();
  return invoke;
}

export async function startModule() {
  try {
    if (moduleFailed()) throw serviceError();
    await (ready ??= initialize());
    if (moduleFailed()) throw serviceError();
  } catch {
    stopModule();
    throw serviceError();
  }
}

const queued = serviceQueue(async request => {
  await startModule();
  try {
    const invoke = await ready;
    const result = await invoke(request);
    if (moduleFailed()) { result?.secretKey?.fill(0); throw serviceError(); }
    return result;
  } catch {
    stopModule();
    throw serviceError();
  }
});

async function execute(request) {
  try { return await queued(request); }
  catch (error) {
    if (profile === "standard") throw new LocalCryptoUnavailable(unavailableMessage);
    throw error;
  }
}

export const keygenAsync = () => execute({ op: "generate" });
export const getPublicKeyAsync = key => execute({ op: "derive", key });
export const signAsync = (message, key) => execute({ op: "sign", key, message });
export async function verifyAsync(signature, message, key) {
  if (!usablePublicKey(key)) return false;
  return execute({ op: "verify", key, message, signature });
}
export function sha256(input) {
  const message = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  return execute({ op: "digest", message });
}

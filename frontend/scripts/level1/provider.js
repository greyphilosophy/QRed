import { Point } from "@noble/ed25519";
import { source, worker, digest } from "qred:level1-artifact";
import { checkResponse, serviceError, serviceQueue } from "./services.js";

export const localEvaluation = Object.freeze(["3"]);

let ready, onApproval;
export function observeApprovals(handler) { onApproval = handler; }

async function initialize() {
  const bytes = Uint8Array.from(atob(source), char => char.charCodeAt(0));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (hash.length !== digest.length || !hash.every((byte, i) => byte === digest[i])) throw serviceError();
  return bytes.buffer;
}

async function run(request) {
  const wasm = await (ready ??= initialize());
  const url = URL.createObjectURL(new Blob([worker], { type: "text/javascript" }));
  let thread, timer;
  try {
    const result = await new Promise((resolve, reject) => {
      thread = new Worker(url);
      const fail = () => reject(serviceError());
      timer = setTimeout(fail, 30000);
      thread.onerror = thread.onmessageerror = fail;
      thread.onmessage = event => resolve(event.data);
      thread.postMessage({ source: wasm, request });
    });
    try {
      const output = checkResponse(request.op, result);
      onApproval?.({ version: result.version, enabled: result.enabled, enforced: result.enforced, service: result.op });
      return output;
    } catch (error) {
      if (result?.secretKey instanceof Uint8Array) result.secretKey.fill(0);
      throw error;
    }
  } finally {
    clearTimeout(timer);
    thread?.terminate();
    URL.revokeObjectURL(url);
  }
}

const execute = serviceQueue(run);

export function releaseOperation(op, wrappingKey, message, protectedKey) {
  if (!["enroll", "protect", "approve"].includes(op)) throw serviceError();
  return execute({ op, key: wrappingKey, message, signature: protectedKey });
}

export async function sha256(input) {
  const message = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  return execute({ op: "digest", message });
}

export const keygenAsync = () => execute({ op: "generate" });
export const getPublicKeyAsync = key => execute({ op: "derive", key });
export const signAsync = (message, key) => execute({ op: "sign", key, message });

export async function verifyAsync(signature, message, key) {
  try {
    const point = Point.fromBytes(key, false);
    if (point.isSmallOrder() || !point.isTorsionFree()) return false;
  } catch { return false; }
  return execute({ op: "verify", key, message, signature });
}

import { Point } from "@noble/ed25519";
import { checkResponse, serviceError } from "./services.js";

export function usablePublicKey(key) {
  try {
    const point = Point.fromBytes(key, false);
    return !point.isSmallOrder() && point.isTorsionFree();
  } catch { return false; }
}

export async function invokeWorker(request, wasm, worker, onApproval) {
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

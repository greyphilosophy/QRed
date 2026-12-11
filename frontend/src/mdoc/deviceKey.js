import { concatenate } from "../byteCodec.js";
import { requireMdoc as check } from "./cbor.js";

export function importDevicePublicKey(key) {
  check(key instanceof Map && key.get(1) === 2 && key.get(-1) === 1 && !key.has(-4));
  const x = key.get(-2), y = key.get(-3);
  check(x instanceof Uint8Array && x.length === 32 && y instanceof Uint8Array && y.length === 32);
  return crypto.subtle.importKey("raw", concatenate([Uint8Array.of(4), x, y]),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

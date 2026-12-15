import combined from "./pins.json" with { type: "json" };
import verification from "./verification.json" with { type: "json" };
import { publicModule } from "./profile.js";

function publicPins() {
  const caller = { ...combined.caller, ...verification.caller };
  delete caller["private.go"];
  return { ...combined, caller, wasm: verification.wasm };
}

export const pins = publicModule ? publicPins() : combined;

export function resources(verify) {
  const settings = verify ? publicPins() : combined;
  return ["wasm", "worker"].map(kind => ({
    ...settings[kind], kind, path: "/assets/qred-go-" + settings[kind].sha256 + (kind === "wasm" ? ".wasm" : ".js"),
  }));
}
export const assets = resources(publicModule);

export async function discardCached(url) {
  for (const name of await caches.keys()) if (/^qred-v\d+$/.test(name)) {
    await (await caches.open(name)).delete(url);
  }
}

export function checkHash(hash, pin) {
  if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== pin.sha256) {
    throw new Error("Module resource differs from the release");
  }
}

export async function checkBytes(bytes, pin) {
  if (bytes.byteLength !== pin.bytes) throw new Error("Wrong module resource size");
  const actual = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  checkHash(actual, pin);
  return bytes;
}

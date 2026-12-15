import pins from "./pins.json" with { type: "json" };

export const assets = ["wasm", "worker"].map(kind => ({
  ...pins[kind], kind, path: "/assets/qred-go-" + pins[kind].sha256 + (kind === "wasm" ? ".wasm" : ".js"),
}));

export async function checkBytes(bytes, pin) {
  if (bytes.byteLength !== pin.bytes) throw new Error("Wrong module resource size");
  const actual = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(actual, b => b.toString(16).padStart(2, "0")).join("") !== pin.sha256) {
    throw new Error("Module resource differs from the release");
  }
  return bytes;
}

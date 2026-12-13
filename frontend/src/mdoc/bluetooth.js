import { MAX_MDOC_BYTES, requireMdoc as check } from "./cbor.js";
import { createProximitySession } from "./proximity.js";

// ISO 18013-5 §8.3.3.1.1, mdoc peripheral server. Web Bluetooth exposes
// neither negotiated MTU nor a peripheral role. Use the minimum ATT MTU.
const stateId = "00000001-a123-48ce-896b-4c76973373e6";
const sendId = "00000002-a123-48ce-896b-4c76973373e6";
const receiveId = "00000003-a123-48ce-896b-4c76973373e6";
const payloadSize = 23 - 3 - 1;

export function supportsNearbyWallet() {
  return globalThis.isSecureContext && typeof globalThis.navigator?.bluetooth?.requestDevice === "function";
}

function failure(code) {
  return Object.assign(new Error("Wallet exchange ended"), { code });
}

async function transfer(device, serviceId, request, signal, onStage) {
  let state, receive, accepting = false, done = false, length = 0, packets = 0;
  const response = new Uint8Array(MAX_MDOC_BYTES);
  let resolveReply, rejectReply;
  const reply = new Promise((resolve, reject) => { resolveReply = resolve; rejectReply = reject; });
  function interrupt() {
    if (!done) {
      done = true;
      rejectReply(failure("disconnected"));
    }
  }
  function onPacket(event) {
    if (done) return;
    const view = event.target.value;
    if (!accepting || !(view instanceof DataView) || view.byteLength < 2 || view.byteLength > 512 ||
        ++packets > Math.ceil(MAX_MDOC_BYTES / payloadSize) || length + view.byteLength - 1 > response.length ||
        view.getUint8(0) > 1) {
      done = true;
      rejectReply(failure("packet"));
      return;
    }
    response.set(new Uint8Array(view.buffer, view.byteOffset + 1, view.byteLength - 1), length);
    length += view.byteLength - 1;
    if (view.getUint8(0) === 0) {
      done = true;
      resolveReply(response.slice(0, length));
    }
  }

  function ensureActive() {
    signal.throwIfAborted();
    if (done) throw failure("disconnected");
  }

  async function send() {
    const connection = await device.gatt.connect();
    if (signal.aborted || done) {
      connection.disconnect();
      throw failure("disconnected");
    }
    const service = await connection.getPrimaryService(serviceId);
    ensureActive();
    state = await service.getCharacteristic(stateId);
    ensureActive();
    const out = await service.getCharacteristic(sendId);
    ensureActive();
    receive = await service.getCharacteristic(receiveId);
    ensureActive();
    state.addEventListener("characteristicvaluechanged", interrupt);
    receive.addEventListener("characteristicvaluechanged", onPacket);
    await state.startNotifications();
    ensureActive();
    await receive.startNotifications();
    ensureActive();
    await state.writeValueWithoutResponse(Uint8Array.of(1));
    for (let i = 0; i < request.length; i += payloadSize) {
      ensureActive();
      const part = request.subarray(i, i + payloadSize);
      accepting = i + part.length === request.length;
      await out.writeValueWithoutResponse(Uint8Array.of(accepting ? 0 : 1, ...part));
    }
    if (!done && !signal.aborted) onStage("waiting");
  }

  device.addEventListener("gattserverdisconnected", interrupt);
  signal.addEventListener("abort", interrupt);
  try {
    const written = send();
    written.catch(rejectReply);
    const bytes = await reply;
    if (device.gatt.connected) {
      const end = async () => {
        await written;
        if (!device.gatt.connected || signal.aborted) return;
        await state.writeValueWithoutResponse(Uint8Array.of(2));
        await receive.stopNotifications();
        await state.stopNotifications();
      };
      await Promise.race([end().catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
    }
    return bytes;
  } finally {
    done = true;
    signal.removeEventListener("abort", interrupt);
    device.removeEventListener("gattserverdisconnected", interrupt);
    state?.removeEventListener("characteristicvaluechanged", interrupt);
    receive?.removeEventListener("characteristicvaluechanged", onPacket);
    device.gatt.disconnect();
    response.fill(0);
  }
}

export async function requestNearbyLicense(engagement, selection, { signal, onStage }) {
  check(supportsNearbyWallet(), "unsupported-browser");
  signal.throwIfAborted();
  const session = new AbortController();
  const cancel = () => session.abort(signal.reason);
  signal.addEventListener("abort", cancel);
  const timer = setTimeout(() => session.abort(failure("timeout")), 120000);
  const stopped = new Promise((_, reject) => {
    session.signal.addEventListener("abort", () => reject(session.signal.reason), { once: true });
  });
  async function run() {
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [engagement.service] }] });
    session.signal.throwIfAborted();
    onStage("connecting");
    const reader = await createProximitySession(engagement, selection);
    session.signal.throwIfAborted();
    const bytes = await transfer(device, engagement.service, reader.message, session.signal, onStage);
    session.signal.throwIfAborted();
    onStage("verifying");
    return reader.verify(bytes);
  }
  try {
    return await Promise.race([run(), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

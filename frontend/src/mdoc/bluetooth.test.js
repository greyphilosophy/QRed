import { afterEach, expect, it, vi } from "vitest";
import { uri } from "../testSupport/nearbyWallet.js";
import { readEngagement } from "./proximity.js";
import { requestNearbyLicense } from "./bluetooth.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function radio() {
  const control = new AbortController();
  const device = new EventTarget();
  const characteristic = () => Object.assign(new EventTarget(), {
    startNotifications: vi.fn(), stopNotifications: vi.fn(), writeValueWithoutResponse: vi.fn(),
  });
  const state = characteristic(), out = characteristic(), incoming = characteristic();
  const characteristics = new Map([
    ["00000001-a123-48ce-896b-4c76973373e6", state],
    ["00000002-a123-48ce-896b-4c76973373e6", out],
    ["00000003-a123-48ce-896b-4c76973373e6", incoming],
  ]);
  const service = { getCharacteristic: id => characteristics.get(id) };
  const disconnect = vi.fn(), getPrimaryService = vi.fn(() => service);
  device.gatt = { connect: vi.fn(() => device.gatt), getPrimaryService, disconnect, connected: true };
  const requestDevice = vi.fn(async () => device);
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { bluetooth: { requestDevice } });
  const waiting = Promise.withResolvers();
  const start = async () => requestNearbyLicense(await readEngagement(uri), ["family_name"], {
    signal: control.signal,
    onStage: stage => { if (stage === "waiting") waiting.resolve(); },
  });
  const notify = packet => {
    incoming.value = new DataView(packet.buffer);
    incoming.dispatchEvent(new Event("characteristicvaluechanged"));
  };
  return { control, start, notify, device, state, out, incoming, requestDevice, disconnect, getPrimaryService, waiting: waiting.promise };
}

it("requires a secure context and an explicit Bluetooth selection", async () => {
  const r = radio();
  vi.stubGlobal("isSecureContext", false);
  await expect(r.start()).rejects.toMatchObject({ code: "unsupported-browser" });
  expect(r.requestDevice).not.toHaveBeenCalled();
  vi.stubGlobal("isSecureContext", true);
  r.requestDevice.mockRejectedValue(new DOMException("cancelled", "NotFoundError"));
  await expect(r.start()).rejects.toMatchObject({ name: "NotFoundError" });
  expect(r.device.gatt.connect).not.toHaveBeenCalled();
});

it("disconnects if starting the exchange fails", async () => {
  const r = radio();
  r.state.writeValueWithoutResponse.mockRejectedValue(new DOMException("failed", "NetworkError"));
  await expect(r.start()).rejects.toMatchObject({ name: "NetworkError" });
  expect(r.out.writeValueWithoutResponse).not.toHaveBeenCalled();
  expect(r.disconnect).toHaveBeenCalledOnce();
});

it("ignores a Bluetooth selection arriving after the check was cleared", async () => {
  const r = radio(), pending = Promise.withResolvers();
  r.requestDevice.mockReturnValue(pending.promise);
  const request = r.start();
  await vi.waitFor(() => expect(r.requestDevice).toHaveBeenCalledOnce());
  r.control.abort();
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  pending.resolve(r.device);
  await pending.promise;
  expect(r.device.gatt.connect).not.toHaveBeenCalled();
});

it("closes a connection completed after cancellation without starting its service", async () => {
  const r = radio(), pending = Promise.withResolvers();
  r.device.gatt.connect.mockReturnValue(pending.promise);
  const request = r.start();
  await vi.waitFor(() => expect(r.device.gatt.connect).toHaveBeenCalledOnce());
  r.control.abort();
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  pending.resolve(r.device.gatt);
  await pending.promise;
  expect(r.disconnect).toHaveBeenCalledTimes(2);
  expect(r.getPrimaryService).not.toHaveBeenCalled();
});

it("subscribes before starting, frames at the minimum MTU and tears down on timeout", async () => {
  vi.useFakeTimers();
  const r = radio();
  const response = r.start();
  await r.waiting;
  expect(r.getPrimaryService).toHaveBeenCalledWith("45efef74-2b2c-4837-a9a3-b0e1d05a6917");
  expect(r.state.startNotifications).toHaveBeenCalledBefore(r.state.writeValueWithoutResponse);
  expect(r.incoming.startNotifications).toHaveBeenCalledBefore(r.state.writeValueWithoutResponse);
  expect(r.state.writeValueWithoutResponse).toHaveBeenCalledWith(Uint8Array.of(1));
  const packets = r.out.writeValueWithoutResponse.mock.calls.map(([part]) => part);
  expect(packets.length).toBeGreaterThan(1);
  expect(packets.slice(0, -1).every(part => part[0] === 1 && part.length === 20)).toBe(true);
  expect(packets.at(-1)[0]).toBe(0);
  expect(packets.at(-1).length).toBeLessThanOrEqual(20);
  const rejection = expect(response).rejects.toMatchObject({ code: "timeout" });
  await vi.advanceTimersByTimeAsync(120000);
  await rejection;
  expect(r.disconnect).toHaveBeenCalled();
});

it.each(["cancel", "disconnect", "end", "bad flag", "empty", "oversized", "too much data"])(
  "terminates incomplete transfers on %s", async cause => {
    const r = radio();
    const response = r.start();
    await r.waiting;
    r.notify(Uint8Array.of(1, 0xa1));
    if (cause === "cancel") r.control.abort();
    if (cause === "disconnect") r.device.dispatchEvent(new Event("gattserverdisconnected"));
    if (cause === "end") r.state.dispatchEvent(new Event("characteristicvaluechanged"));
    if (cause === "bad flag") r.notify(Uint8Array.of(2, 1));
    if (cause === "empty") r.notify(Uint8Array.of(1));
    if (cause === "oversized") r.notify(new Uint8Array(513));
    if (cause === "too much data") {
      const part = new Uint8Array(512).fill(1);
      for (let i = 0; i < 2053; i++) r.notify(part);
    }
    const error = cause === "cancel" ? { name: "AbortError" } :
      { code: ["end", "disconnect"].includes(cause) ? "disconnected" : "packet" };
    await expect(response).rejects.toMatchObject(error);
    expect(r.disconnect).toHaveBeenCalledOnce();
  });

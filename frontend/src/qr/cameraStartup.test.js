import { afterEach, expect, it, vi } from "vitest";
import { alternateLightCameras, getPreferredCameraStream } from "./cameraControls.js";
import { forgetPreferredCamera, preferredCameraId } from "./cameraPreference.js";
import { inspectCameraCapabilities, requestInspectionStream } from "./cameraInspection.js";

function camera(id, capabilities = {}) {
  const stop = vi.fn(), applyConstraints = vi.fn();
  const track = { stop, applyConstraints, getSettings: () => ({ deviceId: id, facingMode: "environment" }),
    getCapabilities: () => capabilities };
  return { getTracks: () => [track], getVideoTracks: () => [track], stop, applyConstraints };
}
const devices = ids => ids.map((deviceId, index) => ({ kind: "videoinput", deviceId, label: `camera2 ${index}, facing back` }));
afterEach(() => { forgetPreferredCamera(preferredCameraId()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("uses a unique video label only when settings cannot identify the active lens", async () => {
  // The flashlight search needs a way back to the working camera. A
  // shared label cannot identify that camera when settings are hidden.
  const [active, other] = devices(["active", "other"]);
  const track = { label: active.label, getSettings() { throw new Error("Settings unavailable"); } };
  const audio = { ...active, deviceId: "mic", kind: "audioinput" };
  const media = { enumerateDevices: async () => [audio, active, other] };
  await expect(alternateLightCameras(track, media)).resolves.toEqual({
    activeId: "active", alternatives: ["other"],
  });
  const shared = { enumerateDevices: async () => [active, { ...other, label: active.label }] };
  await expect(alternateLightCameras(track, shared)).resolves.toEqual({ activeId: undefined, alternatives: [] });
  const identified = { ...track, getSettings: () => ({ deviceId: "other" }) };
  await expect(alternateLightCameras(identified, shared)).resolves.toEqual({
    activeId: "other", alternatives: ["active"],
  });
});

it("ranks each alternate rear camera once even when the browser repeats an ID", async () => {
  // Numbered Android cameras may expose lighting only on a live track.
  // Reopening duplicates wastes the limited search time for other lenses.
  const [active, unknown, focus, light] = devices(["active", "unknown", "focus", "light"]);
  const media = { enumerateDevices: async () => [
    active, unknown, { ...focus, getCapabilities: () => ({ focusMode: ["continuous"] }) },
    { ...light, getCapabilities: () => ({ torch: [false, true] }) },
    { ...unknown, deviceId: "front", label: "Front Camera" }, { ...unknown }, { ...light },
  ] };
  const track = { getSettings: () => ({ deviceId: active.deviceId }) };
  await expect(alternateLightCameras(track, media)).resolves.toEqual({
    activeId: "active", alternatives: ["light", "focus", "unknown"],
  });
});

it("selects a focusing, lit-capable rear lens on the first visit without lighting it or storing a preference", async () => {
  const first = camera("wide", { focusMode: ["none"], torch: false });
  const main = camera("focused", { focusMode: ["continuous"], torch: [false, true] });
  const reopened = camera("focused", { focusMode: ["continuous"], torch: true });
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem() {} });
  const mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValueOnce(first).mockImplementationOnce(() => {
      expect(first.stop).toHaveBeenCalledOnce();
      return main;
    }).mockResolvedValueOnce(reopened),
    enumerateDevices: vi.fn(async () => devices(["wide", "focused"])),
  };
  await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(main);
  expect(mediaDevices.getUserMedia.mock.calls[1][0].video.deviceId).toEqual({ exact: "focused" });
  expect(first.applyConstraints).not.toHaveBeenCalled();
  expect(main.applyConstraints).not.toHaveBeenCalled();
  expect(preferredCameraId()).toBeNull();
  expect(setItem).not.toHaveBeenCalled();
  // Reopen the inspected lens directly during this visit. Opening the
  // default lens or turning on a light again would disrupt the preview.
  main.stop();
  await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(reopened);
  expect(mediaDevices.getUserMedia.mock.calls[2][0].video.deviceId).toEqual({ exact: "focused" });
  expect(mediaDevices.enumerateDevices).toHaveBeenCalledOnce();
  expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(3);
  expect(reopened.applyConstraints).not.toHaveBeenCalled();
});

it("keeps the original lens on a live-capability tie and excludes front and specialist cameras", async () => {
  const first = camera("first"), other = camera("other"), restored = camera("first");
  // Avoid opening specialist lenses even briefly. Equal live scores
  // should return the user to the camera that was already working.
  const forbidden = ["Front Camera", "Back Ultra Wide", "Back Telephoto", "Back Macro", "Back Depth"]
    .map(label => ({ kind: "videoinput", deviceId: label, label }));
  const mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(other).mockResolvedValueOnce(restored),
    enumerateDevices: async () => [...forbidden, ...devices(["first", "other"])],
  };
  await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(restored);
  expect(mediaDevices.getUserMedia.mock.calls.map(([r]) => r.video.deviceId?.exact)).toEqual([undefined, "other", "first"]);
  expect(first.stop).toHaveBeenCalledOnce();
  expect(other.stop).toHaveBeenCalledOnce();
  expect(restored.stop).not.toHaveBeenCalled();
});

it("prefers autofocus over a light alone and bounds the number of ambiguous rear lenses inspected", async () => {
  const first = camera("first"), focus = camera("focus", { focusMode: ["continuous"] });
  const lit = camera("lit", { torch: true }), restored = camera("focus");
  const mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(focus)
      .mockResolvedValueOnce(lit).mockResolvedValueOnce(restored),
    enumerateDevices: async () => devices(["first", "focus", "lit", "extra"]),
  };
  await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(restored);
  expect(mediaDevices.getUserMedia.mock.calls.map(([r]) => r.video.deviceId?.exact)).toEqual([undefined, "focus", "lit", "focus"]);
});

it.each([false, true])("restores the best lens after an unavailable probe (prior improvement: %s)", async improved => {
  // One unavailable lens must end inspection, even if another candidate
  // remains. Restore the best live result instead of prolonging startup.
  const first = camera("first"), focus = camera("focus", { focusMode: ["continuous"] });
  const best = improved ? "focus" : "first";
  const restored = camera(best);
  const ids = improved ? ["first", "focus", "busy"] : ["first", "busy", "extra"];
  const getUserMedia = vi.fn().mockResolvedValueOnce(first);
  if (improved) getUserMedia.mockResolvedValueOnce(focus);
  getUserMedia.mockRejectedValueOnce(new DOMException("Busy", "NotReadableError")).mockResolvedValueOnce(restored);
  const media = { getUserMedia, enumerateDevices: async () => devices(ids) };
  await expect(getPreferredCameraStream(media)).resolves.toBe(restored);
  expect(getUserMedia.mock.calls.map(([request]) => request.video.deviceId?.exact)).toEqual(
    improved ? [undefined, "focus", "busy", best] : [undefined, "busy", best]);
  expect(first.stop).toHaveBeenCalledOnce();
  expect(focus.stop).toHaveBeenCalledTimes(improved ? 1 : 0);
  expect(restored.stop).not.toHaveBeenCalled();
});

// An optional lens must not hold startup indefinitely. getUserMedia itself
// cannot be cancelled, so stop any stream granted after timeout or close.
it("restores the original after a slow probe and releases a late grant without touching the chosen stream", async () => {
  vi.useFakeTimers();
  const first = camera("first"), restored = camera("first"), late = camera("other");
  let grant;
  const mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValueOnce(first).mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }))
      .mockResolvedValueOnce(restored),
    enumerateDevices: async () => devices(["first", "other", "extra"]),
  };
  const opening = getPreferredCameraStream(mediaDevices);
  await vi.advanceTimersByTimeAsync(1500);
  await expect(opening).resolves.toBe(restored);
  expect(mediaDevices.getUserMedia.mock.calls.map(([r]) => r.video.deviceId?.exact)).toEqual([undefined, "other", "first"]);
  grant(late);
  await vi.advanceTimersByTimeAsync(0);
  expect(first.stop).toHaveBeenCalledOnce();
  expect(late.stop).toHaveBeenCalledOnce();
  expect(restored.stop).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("stops a probe granted after close and never asks for a replacement camera", async () => {
  const first = camera("first"), late = camera("other");
  const controller = new AbortController();
  let grant;
  const mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValueOnce(first).mockImplementationOnce(() => new Promise(resolve => { grant = resolve; })),
    enumerateDevices: async () => devices(["first", "other"]),
  };
  const opening = getPreferredCameraStream(mediaDevices, controller.signal);
  await vi.waitFor(() => expect(grant).toBeTypeOf("function"));
  controller.abort();
  await expect(opening).rejects.toMatchObject({ name: "AbortError" });
  grant(late);
  await vi.waitFor(() => expect(late.stop).toHaveBeenCalledOnce());
  expect(first.stop).toHaveBeenCalledOnce();
  expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
});

it.each(["NotAllowedError", "SecurityError"])("does not retry after %s during inspection", async name => {
  const first = camera("first"), error = new DOMException("Denied", name);
  const mediaDevices = { getUserMedia: vi.fn().mockResolvedValueOnce(first).mockRejectedValueOnce(error),
    enumerateDevices: async () => devices(["first", "other"]) };
  await expect(getPreferredCameraStream(mediaDevices)).rejects.toBe(error);
  expect(first.stop).toHaveBeenCalledOnce();
  expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
});

it("rediscovers a camera when the automatically selected device disappears", async () => {
  const mediaDevices = { enumerateDevices: async () => devices(["first", "working"]),
    getUserMedia: vi.fn().mockResolvedValueOnce(camera("first"))
      .mockResolvedValueOnce(camera("working", { focusMode: ["continuous"], torch: true })) };
  const previous = await getPreferredCameraStream(mediaDevices);
  previous.stop();
  const fallback = camera("replacement");
  mediaDevices.enumerateDevices = async () => devices(["replacement"]);
  mediaDevices.getUserMedia.mockRejectedValueOnce(new DOMException("Gone", "NotFoundError")).mockResolvedValueOnce(fallback);
  await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(fallback);
  expect(mediaDevices.getUserMedia.mock.calls.at(-1)[0].video.deviceId).toBeUndefined();
});

// Capability lists can arrive only after the camera starts streaming. Use a
// muted, detached video to let the driver start, without displaying a different
// lens or asking it to turn on a light. The caller continues to own the stream.
it.each(["frame", "timeout", "close", "error", "play rejected", "play throws", "already ready"])("inspects capabilities after streaming and releases the temporary video on %s", async outcome => {
  vi.useFakeTimers();
  const controller = new AbortController(), stream = camera("rear");
  const track = stream.getVideoTracks()[0];
  track.kind = "video";
  let ready = false;
  track.getCapabilities = () => ready ? { focusMode: ["continuous"], torch: true } : {};
  const video = Object.assign(new EventTarget(), { readyState: outcome === "already ready" ? 2 : 0, pause: vi.fn(), play: vi.fn().mockResolvedValue() });
  if (outcome === "play rejected") video.play.mockRejectedValue(new Error("Playback denied"));
  if (outcome === "play throws") video.play.mockImplementation(() => { throw new Error("Playback denied"); });
  const add = vi.spyOn(video, "addEventListener"), remove = vi.spyOn(video, "removeEventListener");
  const abortAdd = vi.spyOn(controller.signal, "addEventListener"), abortRemove = vi.spyOn(controller.signal, "removeEventListener");
  vi.stubGlobal("document", { createElement: vi.fn(() => video) });
  const opening = inspectCameraCapabilities(stream, controller.signal);
  expect(video.srcObject).toBe(stream);
  expect(video.muted).toBe(true);
  expect(video.playsInline).toBe(true);
  if (outcome === "close") {
    controller.abort();
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
  } else {
    if (outcome === "frame") { ready = true; video.dispatchEvent(new Event("loadeddata")); }
    else if (outcome === "timeout") await vi.advanceTimersByTimeAsync(500);
    else if (outcome === "error") video.dispatchEvent(new Event("error"));
    await expect(opening).resolves.toEqual(ready ? { focusMode: ["continuous"], torch: true } : {});
  }
  expect(video.pause).toHaveBeenCalledOnce();
  for (const type of ["loadeddata", "error"]) {
    const listener = add.mock.calls.find(([name]) => name === type)[1];
    expect(remove).toHaveBeenCalledWith(type, listener);
  }
  expect(abortRemove).toHaveBeenCalledWith("abort", abortAdd.mock.calls.find(([name]) => name === "abort")[1]);
  expect(video.srcObject).toBeNull();
  expect(stream.stop).not.toHaveBeenCalled();
  expect(stream.applyConstraints).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

// A rejected inspection must release every track even if the grant arrives
// after the caller has moved on. A timely grant stays owned by the caller.
it.each(["timeout", "close", "success"])("settles an inspection exactly once on %s", async outcome => {
  vi.useFakeTimers();
  const controller = new AbortController(), tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const stream = { getTracks: () => tracks };
  let grant;
  const request = vi.fn(() => new Promise(resolve => { grant = resolve; }));
  const remove = vi.spyOn(controller.signal, "removeEventListener");
  const opening = requestInspectionStream(request, controller.signal, 1500);
  const settled = vi.fn();
  const result = opening.then(value => { settled(); return { value }; }, error => { settled(); return { error }; });
  await vi.advanceTimersByTimeAsync(1499);
  expect(settled).not.toHaveBeenCalled();
  if (outcome === "timeout") await vi.advanceTimersByTimeAsync(1);
  else if (outcome === "close") controller.abort();
  else grant(stream);
  if (outcome === "success") {
    expect(await result).toEqual({ value: stream });
    controller.abort();
  } else {
    expect(await result).toMatchObject({ error: { name: outcome === "timeout" ? "TimeoutError" : "AbortError" } });
    grant(stream);
  }
  await vi.advanceTimersByTimeAsync(1500);
  expect(settled).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
  for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(outcome === "success" ? 0 : 1);
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it("does not request an inspection after the caller has already closed", async () => {
  const controller = new AbortController();
  controller.abort();
  const request = vi.fn();
  await expect(requestInspectionStream(request, controller.signal)).rejects.toBe(controller.signal.reason);
  expect(request).not.toHaveBeenCalled();
});

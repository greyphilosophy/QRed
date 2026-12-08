import { afterEach, expect, it, vi } from "vitest";
import { startCameraSession } from "./cameraSession.js";
import { applyCameraQualityControls } from "./cameraControls.js";
import { createPhotoScanProgress } from "./photoScanProgress.js";
import { forgetPreferredCamera, preferredCameraId } from "./cameraPreference.js";

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const makeStream = () => { const stop = vi.fn(); return { getTracks: () => [{ stop }], stop }; };
function setup(options = {}) {
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const video = { srcObject: null, play: vi.fn().mockResolvedValue(), readyState: 2 };
  const stream = makeStream(), onFrame = vi.fn(), onError = vi.fn();
  const camera = startCameraSession({ video, requestStream: async () => stream, onFrame, onError, ...options });
  return { camera, video, stream, onFrame, onError };
}
afterEach(() => { forgetPreferredCamera(preferredCameraId()); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("starts on the better live camera before the flashlight is used and reopens it with lighting off", async () => {
  const makeCamera = (deviceId, supportsTorch) => {
    const stream = makeStream();
    let torch = false;
    stream.stop.mockImplementation(() => { torch = false; });
    const track = { getSettings: () => ({ deviceId, torch, facingMode: "environment" }),
      getCapabilities: () => ({ torch: supportsTorch }),
      applyConstraints: vi.fn(async request => {
        if (supportsTorch) torch = request.torch?.exact ?? request.advanced?.find(entry => "torch" in entry)?.torch ?? torch;
      }) };
    stream.getVideoTracks = () => [track];
    return stream;
  };
  const first = makeCamera("wide", false), better = makeCamera("main", true), reopened = makeCamera("main", true);
  const mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(better).mockResolvedValueOnce(reopened),
    // Like some Android phones, the device listing reports no light/focus capabilities.
    enumerateDevices: vi.fn(async () => ["wide", "main"].map((deviceId, index) => ({
      kind: "videoinput", deviceId, label: `camera2 ${index}, facing back`,
    }))),
  };
  vi.stubGlobal("navigator", { mediaDevices });
  const button = Object.assign(new EventTarget(), {
    ownerDocument: { getElementById: () => null }, setAttribute() {}, getAttribute: () => null,
  });
  const firstSession = setup({ requestStream: undefined, lightButton: button });
  try {
    await vi.waitFor(() => expect(firstSession.video.srcObject).toBe(better));
    expect(preferredCameraId()).toBeNull();
    expect(first.getVideoTracks()[0].applyConstraints).not.toHaveBeenCalled();
    expect(better.getVideoTracks()[0].applyConstraints).not.toHaveBeenCalled();
    expect(button.textContent).toBe("Flashlight off");
    expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
    button.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(button.textContent).toBe("Flashlight on"));
    expect(firstSession.video.srcObject).toBe(better);
    expect(first.stop).toHaveBeenCalledOnce();
    expect(preferredCameraId()).toBe("main");
    button.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(button.textContent).toBe("Flashlight off"));
    expect(firstSession.video.srcObject).toBe(better);
    expect(better.getVideoTracks()[0].getSettings().torch).toBe(false);
    expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
    expect(preferredCameraId()).toBe("main");
  } finally { firstSession.camera.stop(); }

  const nextSession = setup({ requestStream: undefined, lightButton: button });
  try {
    await vi.waitFor(() => expect(nextSession.video.srcObject).toBe(reopened));
    expect(button.textContent).toBe("Flashlight off");
    expect(reopened.getVideoTracks()[0].applyConstraints).not.toHaveBeenCalled();
    expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(3);
    expect(mediaDevices.getUserMedia.mock.calls[2][0].video.deviceId).toEqual({ exact: "main" });
    expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);
  } finally { nextSession.camera.stop(); }
});

it("releases a delayed camera grant after stop without attaching it or restarting decoding", async () => {
  const pending = deferred();
  const test = setup({ requestStream: () => pending.promise });
  await flush();
  test.camera.stop();
  pending.resolve(test.stream);
  await flush();
  expect(test.stream.stop).toHaveBeenCalledTimes(1);
  expect(test.video.srcObject).toBeNull();
  expect(test.video.play).not.toHaveBeenCalled();
  expect(test.onFrame).not.toHaveBeenCalled();
});

it("stops exactly once and releases a late alternate lens after closing during a flashlight search", async () => {
  const grant = deferred(), initial = makeStream(), late = makeStream();
  const track = { getSettings: () => ({ deviceId: "first" }), getCapabilities: () => ({ torch: false }) };
  initial.getVideoTracks = () => [track];
  const mediaDevices = {
    enumerateDevices: async () => [{ kind: "videoinput", deviceId: "second", label: "Back Camera" }],
    getUserMedia: vi.fn(() => grant.promise),
  };
  vi.stubGlobal("navigator", { mediaDevices });
  const button = Object.assign(new EventTarget(), {
    ownerDocument: { getElementById: () => null }, setAttribute() {}, getAttribute: () => null,
  });
  const { camera, video, onError } = setup({ requestStream: async () => initial, lightButton: button });
  await flush();
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1));
  expect(initial.stop).toHaveBeenCalledTimes(1);
  camera.stop();
  grant.resolve(late); await flush();
  expect(late.stop).toHaveBeenCalledTimes(1);
  expect(video.srcObject).toBeNull();
  expect(button.hidden).toBe(true);
  expect(onError).not.toHaveBeenCalled();
  expect(preferredCameraId()).toBeNull();
});

// Some camera drivers wait for playback before applying focus or zoom.
// These controls are optional and must never gate the preview or frame loop.
it("plays and scans while camera controls are pending and leaves a replacement session untouched", async () => {
  const controls = deferred();
  const first = setup({ prepareStream: () => controls.promise });
  await flush();
  expect(first.video.srcObject).toBe(first.stream);
  expect(first.video.play).toHaveBeenCalledTimes(1);
  expect(first.onFrame).toHaveBeenCalledTimes(1);
  first.camera.stop();
  const second = setup({ video: first.video });
  await flush();
  controls.resolve();
  await flush();
  expect(first.stream.stop).toHaveBeenCalledTimes(1);
  expect(first.video.srcObject).toBe(second.stream);
  expect(first.onFrame).toHaveBeenCalledTimes(1);
  second.camera.stop(); second.camera.stop();
  expect(second.stream.stop).toHaveBeenCalledTimes(1);
  expect(first.video.srcObject).toBeNull();
});

// Keep the scanner session while the user changes tabs, but own a camera
// only while visible. Closing or leaving the page permanently ends the session.
it("releases a hidden tab's stream and reopens only while the scanner is still open", async () => {
  const page = Object.assign(new EventTarget(), { hidden: true });
  vi.stubGlobal("document", page);
  const first = makeStream(), second = makeStream();
  const requestStream = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const test = setup({ requestStream });
  function hide(hidden) {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  }
  expect(requestStream).not.toHaveBeenCalled();
  hide(false); hide(false);
  await flush();
  expect(test.video.srcObject).toBe(first);
  hide(true);
  expect(first.stop).toHaveBeenCalledTimes(1);
  expect(test.video.srcObject).toBeNull();
  hide(false);
  await flush();
  expect(test.video.srcObject).toBe(second);
  test.camera.stop();
  hide(true); hide(false);
  expect(second.stop).toHaveBeenCalledTimes(1);
  expect(requestStream).toHaveBeenCalledTimes(2);
});

// Some drivers ignore torch:false. Ending that stream turns off its
// light even when the controls fail. Keep decoding the captured pixels.
it.each(["resume", "close", "replacement"])("releases a torch that ignores off and respects %s after processing", async outcome => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const button = Object.assign(new EventTarget(), {
    ownerDocument: { getElementById: () => null }, setAttribute() {}, getAttribute: () => null,
  });
  const makeCamera = () => {
    const stream = makeStream();
    let lit = false;
    stream.stop.mockImplementation(() => { lit = false; });
    const track = { getSettings: () => ({ deviceId: "rear", torch: lit }), getCapabilities: () => ({ torch: true }),
      applyConstraints: async request => { if (request.torch?.exact) lit = true; } };
    stream.getVideoTracks = () => [track];
    return stream;
  };
  const first = makeCamera(), next = makeCamera();
  const getUserMedia = vi.fn(async () => next);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const progress = createPhotoScanProgress();
  const { camera, video } = setup({ requestStream: async () => first, lightButton: button, progress });
  await flush();
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(button.textContent).toBe("Flashlight on"));
  const capture = progress.begin("captured");
  await vi.waitFor(() => expect(first.stop).toHaveBeenCalledOnce());
  expect(first.getVideoTracks()[0].getSettings().torch).toBe(false);
  for (const hidden of [true, false]) { page.hidden = hidden; page.dispatchEvent(new Event("visibilitychange")); }
  expect(video.srcObject).toBeNull();
  expect(getUserMedia).not.toHaveBeenCalled();
  // Clearing progress also happens during teardown or photo replacement.
  // Recheck on the next visible frame before asking for the camera again.
  capture.stop();
  expect(getUserMedia).not.toHaveBeenCalled();
  const reopen = requestAnimationFrame.mock.lastCall[0];
  if (outcome === "close") camera.stop();
  const replacement = outcome === "replacement" ? progress.begin("captured") : null;
  reopen(); await flush();
  if (replacement) {
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(video.srcObject).toBeNull();
    replacement.stop();
    expect(getUserMedia).not.toHaveBeenCalled();
    requestAnimationFrame.mock.lastCall[0]();
    await flush();
  }
  if (outcome !== "close") {
    expect(getUserMedia.mock.calls[0][0].video.deviceId).toEqual({ exact: "rear" });
    expect(next.getVideoTracks()[0].getSettings().torch).toBe(true);
  } else expect(getUserMedia).not.toHaveBeenCalled();
  camera.stop();
});

it("ignores a stale grant after switching back to a newer preview", async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const oldGrant = deferred(), old = makeStream(), current = makeStream();
  const test = setup({ requestStream: vi.fn().mockReturnValueOnce(oldGrant.promise).mockResolvedValueOnce(current) });
  page.hidden = true; page.dispatchEvent(new Event("visibilitychange"));
  page.hidden = false; page.dispatchEvent(new Event("visibilitychange"));
  await flush();
  oldGrant.resolve(old);
  await flush();
  expect(old.stop).toHaveBeenCalledTimes(1);
  expect(test.video.srcObject).toBe(current);
  expect(current.stop).not.toHaveBeenCalled();
  expect(test.onError).not.toHaveBeenCalled();
  test.camera.stop();
});

it("reports a stuck permission request and releases a grant arriving after the timeout", async () => {
  vi.useFakeTimers();
  const pending = deferred();
  const test = setup({ requestStream: () => pending.promise });
  await vi.advanceTimersToNextTimerAsync();
  expect(test.onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/permission/i) }), "access");
  pending.resolve(test.stream);
  await flush();
  expect(test.stream.stop).toHaveBeenCalledTimes(1);
  expect(test.video.play).not.toHaveBeenCalled();
});

it("releases the camera if playback never delivers its first frame", async () => {
  vi.useFakeTimers();
  const test = setup({ waitForMetadata: true, video: { readyState: 0, play: () => new Promise(() => {}) } });
  await flush();
  await vi.advanceTimersToNextTimerAsync();
  expect(test.onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/did not deliver a preview/) }), "play");
  expect(test.stream.stop).toHaveBeenCalledTimes(1);
});

it("releases tracks and scheduled decoding if video playback fails", async () => {
  const playing = Promise.reject(new Error("Playback blocked"));
  const video = { srcObject: null, play: () => playing, readyState: 2 };
  const test = setup({ video });
  await flush();
  expect(test.onError).toHaveBeenCalledWith(expect.objectContaining({ message: "Playback blocked" }), "play");
  expect(test.stream.stop).toHaveBeenCalledTimes(1);
  expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  expect(video.srcObject).toBeNull();
});

// Count from completion so expensive decoding still yields to input.
it("starts cooldown at decode completion and cancels metadata/frame callbacks on stop", async () => {
  let now = 0, tick;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const onFrame = vi.fn(() => { now += 300; });
  const test = setup({ onFrame, waitForMetadata: true });
  requestAnimationFrame.mockImplementation(callback => { tick = callback; return 7; });
  await flush();
  expect(onFrame).toHaveBeenCalledTimes(1);
  now = 424; tick();
  expect(onFrame).toHaveBeenCalledTimes(1);
  now = 425; tick();
  expect(onFrame).toHaveBeenCalledTimes(2);
  const metadata = test.video.onloadedmetadata;
  test.camera.stop(); tick(); metadata();
  expect(onFrame).toHaveBeenCalledTimes(2);
  expect(test.video.onloadedmetadata).toBeNull();
  expect(cancelAnimationFrame).toHaveBeenCalledWith(7);
});

// A fresh input owns a single picker result. It cannot deliver an old
// photo to a replacement scanner or change the normal gallery picker.
it.each(["photo", "cancel", "close"])("owns one isolated phone picker through %s", async outcome => {
  const inputs = [];
  const gallery = { type: "file", accept: "image/*", setAttribute: vi.fn(), click: vi.fn() };
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    querySelector: vi.fn(() => gallery),
    getElementById: vi.fn(() => gallery),
    body: { append: vi.fn(input => inputs.push(input)) },
    createElement: vi.fn(() => Object.assign(new EventTarget(), {
      setAttribute: vi.fn(), click: vi.fn(), remove: vi.fn(),
    })),
  });
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => [] } });
  vi.stubGlobal("ImageCapture", undefined);
  const makeButton = () => Object.assign(new EventTarget(), {
    ownerDocument: { getElementById: () => null },
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
  });
  const requestStream = vi.fn(async () => {
    const stream = makeStream();
    stream.getVideoTracks = () => [{
      getSettings: () => ({ deviceId: "rear" }), getCapabilities: () => ({ torch: false }),
    }];
    return stream;
  });
  const pending = deferred();
  const onPhonePhoto = vi.fn(() => pending.promise);
  const button = makeButton();
  const first = setup({ lightButton: button, requestStream, onPhonePhoto });
  let second;
  const openPicker = async light => {
    await vi.waitFor(() => expect(light.hidden).toBe(false));
    light.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(light.textContent).toBe("Use phone camera"));
    light.dispatchEvent(new Event("click"));
  };
  try {
    await openPicker(button);
    expect(inputs).toHaveLength(1);
    const [input] = inputs;
    expect(page.createElement).toHaveBeenCalledWith("input");
    expect(input).not.toBe(gallery);
    expect(input.type).toBe("file");
    expect(input.accept).toBe("image/*");
    expect(input.setAttribute).toHaveBeenCalledWith("capture", "environment");
    expect(input.click).toHaveBeenCalledOnce();
    expect(first.video.srcObject).toBeNull();
    expect(requestStream).toHaveBeenCalledOnce();
    const file = new Blob(["fictional document"], { type: "image/png" });
    if (outcome === "photo") {
      input.files = [file];
      input.dispatchEvent(new Event("change"));
      await flush();
      expect(onPhonePhoto).toHaveBeenCalledOnce();
      expect(onPhonePhoto).toHaveBeenCalledWith(file);
      input.dispatchEvent(new Event("cancel"));
      await flush();
      expect(input.remove).toHaveBeenCalledOnce();
      expect(requestStream).toHaveBeenCalledOnce();
      pending.resolve();
      await flush();
      expect(requestStream).toHaveBeenCalledTimes(2);
      expect(onPhonePhoto).toHaveBeenCalledOnce();
    } else if (outcome === "cancel") {
      input.dispatchEvent(new Event("cancel"));
      input.files = [file];
      input.dispatchEvent(new Event("change"));
      await flush();
      expect(onPhonePhoto).not.toHaveBeenCalled();
      expect(requestStream).toHaveBeenCalledTimes(2);
    } else {
      first.camera.stop();
      const replacementButton = makeButton(), onReplacementPhoto = vi.fn();
      second = setup({ lightButton: replacementButton, requestStream, onPhonePhoto: onReplacementPhoto });
      await openPicker(replacementButton);
      expect(inputs).toHaveLength(2);
      expect(inputs[1]).not.toBe(input);
      input.files = [file];
      input.dispatchEvent(new Event("change"));
      await flush();
      expect(onPhonePhoto).not.toHaveBeenCalled();
      expect(onReplacementPhoto).not.toHaveBeenCalled();
      expect(second.video.srcObject).toBeNull();
      expect(requestStream).toHaveBeenCalledTimes(2);
      inputs[1].files = [file];
      inputs[1].dispatchEvent(new Event("change"));
      await flush();
      expect(onReplacementPhoto).toHaveBeenCalledOnce();
      expect(onReplacementPhoto).toHaveBeenCalledWith(file);
      expect(requestStream).toHaveBeenCalledTimes(3);
    }
    expect(input.remove).toHaveBeenCalledOnce();
    expect(gallery.setAttribute).not.toHaveBeenCalled();
    expect(gallery.click).not.toHaveBeenCalled();
    expect(first.onError).not.toHaveBeenCalled();
  } finally {
    pending.resolve();
    first.camera.stop();
    second?.camera.stop();
  }
});

// An exact device may disappear while the system camera or tab is away.
// Only recover from a non-permission failure; forget that exact device.
// The alternate's torch constraints include the same focus, exposure and
// zoom preferences. A concurrent second request could reset its light.
it.each(["available", "NotFoundError", "NotAllowedError", "SecurityError"])(
  "probes a lit alternate once and handles its %s on tab return", async outcome => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    vi.stubGlobal("ImageCapture", undefined);
    const makeCamera = (deviceId, supportsTorch) => {
      const stream = makeStream();
      let torch = false;
      const track = {
        getSettings: () => ({ deviceId, torch, facingMode: "environment" }),
        getCapabilities: () => supportsTorch ? {
          torch: true, focusMode: ["continuous"], exposureMode: ["continuous"],
          whiteBalanceMode: ["continuous"], zoom: { min: 1, max: 2, step: 0.1 },
        } : { torch: false },
        applyConstraints: vi.fn(async request => {
          if (request.torch?.exact !== undefined) torch = request.torch.exact;
          else torch = false;
        }),
      };
      stream.getVideoTracks = () => [track];
      return stream;
    };
    const initial = makeCamera("initial", false), alternate = makeCamera("alternate", true);
    const reopened = makeCamera("alternate", true), fallback = makeCamera("fallback", false);
    const error = new DOMException("Fictional camera failure", outcome === "available" ? "NotFoundError" : outcome);
    const getUserMedia = vi.fn().mockResolvedValueOnce(alternate);
    if (outcome === "available") getUserMedia.mockResolvedValueOnce(reopened);
    else getUserMedia.mockRejectedValueOnce(error);
    vi.stubGlobal("navigator", { mediaDevices: {
      getUserMedia,
      enumerateDevices: async () => [{ kind: "videoinput", deviceId: "alternate", label: "Back Camera" }],
    } });
    const button = Object.assign(new EventTarget(), {
      ownerDocument: { getElementById: () => null }, setAttribute() {}, getAttribute: () => null,
    });
    const nextFallback = makeCamera("fallback-next", false);
    const requestStream = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(fallback).mockResolvedValueOnce(nextFallback);
    const prepareStream = vi.fn(applyCameraQualityControls);
    const test = setup({ requestStream, prepareStream, lightButton: button });
    const hide = hidden => { page.hidden = hidden; page.dispatchEvent(new Event("visibilitychange")); };
    try {
      await vi.waitFor(() => expect(test.video.srcObject).toBe(initial));
      button.dispatchEvent(new Event("click"));
      await vi.waitFor(() => expect(button.textContent).toBe("Flashlight on"));
      expect(test.video.srcObject).toBe(alternate);
      expect(initial.stop).toHaveBeenCalledOnce();
      expect(getUserMedia).toHaveBeenCalledOnce();
      expect(getUserMedia.mock.calls[0][0].video.deviceId).toEqual({ exact: "alternate" });
      expect(preferredCameraId()).toBe("alternate");
      expect(prepareStream.mock.calls).toEqual([[initial]]);
      const track = alternate.getVideoTracks()[0];
      expect(track.applyConstraints).toHaveBeenCalledOnce();
      expect(track.applyConstraints).toHaveBeenCalledWith({
        torch: { exact: true },
        advanced: [{ focusMode: "continuous" }, { exposureMode: "continuous" },
          { whiteBalanceMode: "continuous" }, { zoom: 1 }],
      });
      expect(track.getSettings().torch).toBe(true);
      hide(true);
      expect(alternate.stop).toHaveBeenCalledOnce();
      expect(test.video.srcObject).toBeNull();
      hide(false);
      await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
      expect(getUserMedia.mock.calls[1][0].video.deviceId).toEqual({ exact: "alternate" });
      if (outcome === "available") {
        await vi.waitFor(() => expect(test.video.srcObject).toBe(reopened));
        expect(preferredCameraId()).toBe("alternate");
        expect(requestStream).toHaveBeenCalledOnce();
        expect(prepareStream.mock.calls).toEqual([[initial], [reopened]]);
        expect(test.onError).not.toHaveBeenCalled();
      } else if (outcome === "NotFoundError") {
        await vi.waitFor(() => expect(test.video.srcObject).toBe(fallback));
        expect(preferredCameraId()).toBeNull();
        expect(requestStream).toHaveBeenCalledTimes(2);
        expect(prepareStream.mock.calls).toEqual([[initial], [fallback]]);
        expect(test.onError).not.toHaveBeenCalled();
        hide(true); hide(false);
        await flush();
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        expect(requestStream).toHaveBeenCalledTimes(3);
        expect(test.video.srcObject).toBe(nextFallback);
      } else {
        await vi.waitFor(() => expect(test.onError).toHaveBeenCalledWith(error, "access"));
        expect(test.video.srcObject).toBeNull();
        expect(requestStream).toHaveBeenCalledOnce();
        hide(true); hide(false);
        await flush();
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        expect(requestStream).toHaveBeenCalledOnce();
      }
    } finally { test.camera.stop(); }
  },
);

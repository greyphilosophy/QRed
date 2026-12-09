/* @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { createPhotoScanProgress } from "./photoScanProgress.js";
import { attachCameraLight, stillPhotoLighting } from "./cameraLight.js";
import { captureCameraPhoto } from "./cameraPhoto.js";

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("offers native phone framing when the driver refuses or silently ignores the requested zoom", async () => {
  for (const reject of [false, true]) {
    const button = document.createElement("button"), select = document.createElement("select"), hint = document.createElement("p");
    hint.id = "framing-hint"; button.setAttribute("aria-describedby", hint.id); document.body.replaceChildren(button, select, hint);
    const track = { getCapabilities: () => ({ zoom: { min: 1, max: 3 } }), getSettings: () => ({ zoom: 1 }),
      applyConstraints: async () => { if (reject) throw new DOMException("Unsupported", "OverconstrainedError"); } };
    const onPhoneCamera = vi.fn(), { detach } = attachCameraLight(button, track, { framingSelect: select, onPhoneCamera });
    select.value = "1.7"; select.dispatchEvent(new Event("change")); await flush();
    expect(hint.textContent).toContain("For 1×");
    expect([...select.options].map(option => option.value)).toEqual(["", "phone"]);
    select.value = "phone"; select.dispatchEvent(new Event("change"));
    expect(onPhoneCamera).toHaveBeenCalledOnce();
    detach();
  }
});

function setup({ modes = [false, true], flash = [], report = true, apply, photoCaps, ...controls } = {}) {
  let torch = false;
  const canReport = typeof report === "function" ? report : () => report;
  const track = { kind: "video", readyState: "live", getCapabilities: () => ({ torch: modes, exposureMode: ["continuous"] }),
    getSettings: () => canReport(torch) ? { torch } : {}, applyConstraints: vi.fn(async request => {
      if (apply) return apply(request);
      torch = request.torch?.exact ?? request.advanced.find(entry => "torch" in entry)?.torch;
    }) };
  const takePhoto = vi.fn().mockResolvedValue(new Blob());
  vi.stubGlobal("ImageCapture", class { getPhotoCapabilities() { return photoCaps ? photoCaps() : Promise.resolve({ fillLightMode: flash,
    imageWidth: { max: 4000 }, imageHeight: { max: 3000 } }); } takePhoto = takePhoto; });
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4000, height: 3000, close() {} })));
  const button = document.createElement("button"), hint = document.createElement("p");
  hint.id = "light-help"; button.setAttribute("aria-describedby", hint.id);
  document.body.replaceChildren(button, hint);
  const video = document.createElement("video"), progress = createPhotoScanProgress();
  video.srcObject = { getVideoTracks: () => [track] };
  const { detach, resumeTorch } = attachCameraLight(button, track, { video, progress, ...controls });
  const canvas = { width: 1, height: 1, getContext: () => ({ drawImage() {}, getImageData: () => ({ width: 4000, height: 3000 }) }) };
  return { track, video, progress, button, hint, takePhoto, detach, resumeTorch, capture: options => captureCameraPhoto(video, canvas, options) };
}

// Once the shutter returns, processing uses the saved photo and the torch can pause.
it("lights the single capture, pauses before reading the photo, and relights only for the next preview", async () => {
  const { button, track, progress, takePhoto, capture, resumeTorch } = setup();
  const shots = [];
  takePhoto.mockImplementation(async () => { shots.push(track.getSettings().torch); return new Blob(["photo"]); });
  button.click(); await flush();
  const attempt = progress.begin("capturing");
  await capture({ onPhotoTaken: attempt.photoReady });
  expect(shots).toEqual([true]);
  expect(track.getSettings().torch).toBe(false);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
  attempt.stage({ stage: "footer", elapsedMs: 500 });
  resumeTorch();
  expect(track.getSettings().torch).toBe(false);
  attempt.stop();
  expect(track.getSettings().torch).toBe(false);
  await resumeTorch();
  expect(track.getSettings().torch).toBe(true);
  expect(track.applyConstraints.mock.calls.map(([request]) => request.torch.exact)).toEqual([true, false, true]);
});

it("does not relight a track that ended while its torch was paused", async () => {
  const { button, track, progress, resumeTorch } = setup();
  button.click(); await flush();
  const attempt = progress.begin("captured");
  await flush();
  expect(track.getSettings().torch).toBe(false);
  attempt.stop();
  track.readyState = "ended";
  await resumeTorch();
  expect(track.applyConstraints.mock.calls.map(([request]) => request.torch.exact)).toEqual([true, false]);
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
});

it.each(["off", "flash"])("leaves the user's %s choice alone between photos", async mode => {
  const { button, track, progress, resumeTorch } = setup({ modes: mode === "off", flash: ["flash"] });
  await flush();
  if (mode === "flash") { button.click(); await flush(); }
  const capture = progress.begin("captured");
  capture.stop();
  await resumeTorch();
  expect(track.applyConstraints).not.toHaveBeenCalled();
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: mode });
});

// A manual capture can beat the next preview frame after a cancelled read.
it("waits for a slow pause before lighting an immediate second shutter and ignores a stale scan", async () => {
  const { track, button, progress } = setup();
  button.click(); await flush();
  let finish;
  const apply = track.applyConstraints.getMockImplementation();
  track.applyConstraints.mockImplementationOnce(request => new Promise(resolve => { finish = () => resolve(apply(request)); }));
  const first = progress.begin("captured");
  const second = progress.begin("capturing");
  first.stop(); first.photoReady();
  const lighting = stillPhotoLighting(track);
  finish();
  expect(await lighting).toEqual({});
  expect(track.getSettings().torch).toBe(true);
  second.stop();
});

it.each(["torch", "flash"])("holds the chosen %s through a native shutter and dimension retry", async mode => {
  const { button, track, takePhoto, capture } = setup({ modes: mode === "torch", flash: ["off", "flash"] });
  await flush();
  button.click();
  takePhoto.mockRejectedValueOnce(new DOMException("size", "OverconstrainedError"));
  await capture();
  const lighting = mode === "flash" ? { fillLightMode: "flash" } : {};
  expect(takePhoto.mock.calls).toEqual([[{ ...lighting, imageWidth: 4000, imageHeight: 3000 }], [lighting]]);
  expect(track.getSettings().torch).toBe(mode === "torch");
  button.click(); await flush();
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
});

it("falls back to a shutter flash when the driver silently skips both torch requests", async () => {
  const { track, button } = setup({ flash: ["flash"], apply: async () => {} });
  await flush(); button.click(); await flush();
  expect(track.applyConstraints).toHaveBeenCalledTimes(2);
  expect(button.textContent).toBe("Photo flash on");
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "flash" });
});

// Keep the off switch if the light is still on. Switching to photo flash
// would leave the user unable to turn off the preview torch.
it("retries torch shutdown when the driver ignores both off requests despite offering flash", async () => {
  const { button, track } = setup({ flash: ["flash"] });
  await flush();
  button.click(); await flush();
  expect(track.getSettings().torch).toBe(true);
  track.applyConstraints.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  button.click(); await flush();
  expect(track.getSettings().torch).toBe(true);
  expect(button.disabled).toBe(false);
  expect(button.textContent).toBe("Flashlight on");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(await stillPhotoLighting(track)).toEqual({});
  button.click(); await flush();
  expect(track.getSettings().torch).toBe(false);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
});

it("shows unavailable if requested lighting fails and has no shutter alternative", async () => {
  const { track, button } = setup({ apply: async () => { throw new DOMException("denied", "SecurityError"); } });
  button.click(); await flush();
  expect(button.textContent).toBe("Flashlight unavailable");
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(track.applyConstraints).toHaveBeenCalledTimes(1);
});

it("keeps an unsupported light visible, with Camera app guidance on tap", async () => {
  const { button, hint, track, detach } = setup({ modes: [false], flash: ["off"] });
  await flush();
  expect(button.hidden).toBe(false);
  expect(button.textContent).toBe("Flashlight unavailable");
  button.click(); await flush();
  expect(hint.textContent).toMatch(/Camera app.*photo/);
  expect(track.applyConstraints).not.toHaveBeenCalled();
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
  button.click();
  expect(hint.textContent).toBe("");
  detach();
  expect(button.hidden).toBe(true);
  expect(hint.textContent).toBe("");
});

it("ignores late results after the camera closes", async () => {
  let finish;
  const { button, detach, track } = setup({ apply: () => new Promise(resolve => { finish = resolve; }) });
  button.click(); detach(); finish(); await flush();
  expect(button.hidden).toBe(true);
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
});

it("offers the native camera on the next user gesture and never launches it during discovery", async () => {
  const onPhoneCamera = vi.fn(), search = vi.fn();
  const { button } = setup({ modes: [], report: false, apply: async () => {}, onPhoneCamera, onLightUnavailable: search });
  button.click(); await flush();
  expect(search).toHaveBeenCalledTimes(1);
  expect(button.textContent).toBe("Use phone camera");
  expect(onPhoneCamera).not.toHaveBeenCalled();
  button.click();
  expect(onPhoneCamera).toHaveBeenCalledTimes(1);
});

it("rechecks the preview torch and photo flash when playback starts", async () => {
  const modes = [];
  const { track, button, video } = setup({ modes, report: false });
  expect(button.textContent).toBe("Try flashlight");
  modes.push(false, true);
  video.dispatchEvent(new Event("playing"));
  expect(button.textContent).toBe("Flashlight off");
  expect(track.applyConstraints).not.toHaveBeenCalled();
  let streaming = false;
  const shutter = setup({ modes: false, photoCaps: () => {
    if (!streaming) throw new Error("Camera starting");
    return Promise.resolve({ fillLightMode: ["flash"] });
  } });
  streaming = true;
  shutter.video.dispatchEvent(new Event("playing")); await flush();
  expect(shutter.button.textContent).toBe("Photo flash off");
});

// An unknown constraint can resolve without doing anything. For an
// unadvertised torch, require confirmation from the lens before saying on.
it("accepts an unadvertised torch only after the driver confirms the change", async () => {
  let hasReported = false;
  const confirmed = setup({ modes: [], report: on => { if (on) hasReported = true; return hasReported; } });
  confirmed.button.click(); await flush();
  expect(confirmed.button.textContent).toBe("Flashlight on");
  expect(await stillPhotoLighting(confirmed.track)).toEqual({});
  confirmed.button.click(); await flush();
  expect(confirmed.button.textContent).toBe("Flashlight off");
  const ignored = setup({ modes: [], report: false, apply: async () => {} });
  ignored.button.click(); await flush();
  expect(ignored.button.textContent).toBe("Flashlight unavailable");
  expect(ignored.button.getAttribute("aria-pressed")).toBe("false");
  expect(ignored.hint.textContent).toMatch(/Camera app/);
});

// Hiding the button alone would still let a late query read a closed device.
it("discards flash capabilities received after detaching without probing the track again", async () => {
  let finish;
  const { button, track, detach } = setup({ modes: false, photoCaps: () => new Promise(resolve => { finish = resolve; }) });
  const capabilities = vi.spyOn(track, "getCapabilities"), settings = vi.spyOn(track, "getSettings");
  detach();
  finish({ fillLightMode: ["flash"] }); await flush();
  expect(capabilities).not.toHaveBeenCalled();
  expect(settings).not.toHaveBeenCalled();
  expect(button.hidden).toBe(true);
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
});

it("keeps a late discovery from enabling the light during capture", async () => {
  let finish;
  const { button, progress, track, detach } = setup({ modes: false, photoCaps: () => new Promise(resolve => { finish = resolve; }) });
  const capture = progress.begin("capturing");
  finish({ fillLightMode: ["flash"] }); await flush();
  expect(button.textContent).toBe("Photo flash off");
  expect(button.disabled).toBe(true);
  button.click();
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "off" });
  capture.stop();
  expect(button.disabled).toBe(false);
  detach();
  expect(button.hidden).toBe(true);
});

// A slow shutter capability query must not hold up an ordinary capture.
it("limits the wait for flash discovery to 750 ms and offers late flash for a future photo", async () => {
  vi.useFakeTimers();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { track, button } = setup({ modes: false, photoCaps: () => pending });
  button.click();
  const ready = vi.fn();
  const lighting = stillPhotoLighting(track).then(ready);
  await vi.advanceTimersByTimeAsync(749);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ready).toHaveBeenCalledExactlyOnceWith({ fillLightMode: "off" });
  await lighting;
  finish({ fillLightMode: ["flash"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(button.textContent).toBe("Photo flash off");
  button.click();
  expect(await stillPhotoLighting(track)).toEqual({ fillLightMode: "flash" });
});

it("releases the shutter and explains the fallback if the camera never answers a light request", async () => {
  vi.useFakeTimers();
  const never = () => new Promise(() => {});
  const { track, button, hint } = setup({ modes: [], report: false, apply: never, photoCaps: never });
  button.click();
  const lighting = stillPhotoLighting(track);
  await vi.advanceTimersByTimeAsync(1600);
  expect(await lighting).toEqual({ fillLightMode: "off" });
  expect(button.textContent).toBe("Flashlight unavailable");
  expect(hint.textContent).toMatch(/Camera app/);
  expect(button.disabled).toBe(false);
});

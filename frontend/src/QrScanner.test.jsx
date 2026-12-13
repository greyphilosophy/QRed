/* @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import jsQR from "jsqr";
import { createQrFrameScanner } from "./qr/scanQrImage.js";
import { createLiveScanWorker, scanPhotoInWorker } from "./qr/photoScanClient.js";
import { scanPageAlignedImage } from "./qr/pageAlignedScan.js";
import { createQRedSeals } from "./qredSealer.js";
import { createQRedQrData } from "./qredQr.js";
import { applyCameraQualityControls, applyContinuousCameraFocus, decodeCanvasFrame, findPreferredMainCamera, getPreferredCameraStream, isCameraFrameReady, manualCapturePendingAction, MANUAL_CAPTURE_PENDING_TIMEOUT_MS, QrScanner, qrScanAction, QR_CAMERA_CONSTRAINTS } from "./QrScanner.jsx";

vi.mock("./qr/photoScanClient.js", () => ({
  preparePhotoScanner: vi.fn(), scanPhotoInWorker: vi.fn(),
  createLiveScanWorker: vi.fn(() => {
    const client = { busy: false };
    client.scan = vi.fn(() => { client.busy = true; return true; });
    client.reset = vi.fn(() => { client.busy = false; });
    client.stop = vi.fn(() => { client.busy = false; });
    return client;
  }),
}));
vi.mock("jsqr", () => ({ default: vi.fn() }));
vi.mock("./qr/pageAlignedScan.js", async importOriginal => {
  const actual = await importOriginal();
  const scanPageAlignedImage = vi.fn(() => []), scanPageAlignedPreview = vi.fn(() => []);
  return { ...actual, scanPageAlignedImage, scanPageAlignedPreview,
    createPageAlignedScanner: vi.fn(image => ({
      inspect: () => ({ status: "interrupted", candidateCount: 0 }),
      scan: options => (options.deep ? scanPageAlignedImage : scanPageAlignedPreview)(image, options),
    })),
  };
});
vi.mock("./qr/photoScanPreparation.js", () => ({ createPhotoScanPreparation: vi.fn(source => ({ source,
  paper: () => ({ status: "interrupted", reason: "deadline" }),
  curved: () => ({ status: "interrupted", reason: "deadline" }),
})) }));

describe("QrScanner camera controls", () => {
  it("requests the rear camera at an efficient resolution for mobile scanning", () => {
    expect(QR_CAMERA_CONSTRAINTS).toEqual({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 3840 },
        height: { ideal: 2880 },
      },
    });
  });

  it("enables continuous focus, exposure, white balance, and resets to 1× zoom when supported", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const stream = {
      getVideoTracks: () => [{
        applyConstraints,
        getCapabilities: () => ({
          focusMode: ["manual", "continuous"],
          exposureMode: ["continuous"],
          whiteBalanceMode: ["none", "continuous"],
          torch: true,
          zoom: { min: 1, max: 3, step: 0.1 },
        }),
      }],
    };

    await applyCameraQualityControls(stream);

    expect(applyConstraints).toHaveBeenCalledWith({
      advanced: [
        { focusMode: "continuous" },
        { exposureMode: "continuous" },
        { whiteBalanceMode: "continuous" },
        { zoom: 1 },
      ],
    });
  });

  it("keeps the old focus helper wired to non-surprising quality controls", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const stream = {
      getVideoTracks: () => [{
        applyConstraints,
        getCapabilities: () => ({ zoom: { min: 1, max: 3 } }),
      }],
    };

    await applyContinuousCameraFocus(stream);

    expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 1 }] });
  });

  it("does not enable an advertised torch", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const stream = {
      getVideoTracks: () => [{
        applyConstraints,
        getCapabilities: () => ({ torch: true }),
      }],
    };

    await applyCameraQualityControls(stream);

    expect(applyConstraints).not.toHaveBeenCalled();
  });

  it("prefers the main wide camera over a telephoto camera after permission unlocks labels", async () => {
    const firstStop = vi.fn();
    const firstStream = {
      getTracks: () => [{ stop: firstStop }],
      getVideoTracks: () => [{ label: "Back Telephoto Camera" }],
    };
    const mainStream = { getTracks: () => [], getVideoTracks: () => [{ label: "Back Wide Camera" }] };
    const mediaDevices = {
      getUserMedia: vi.fn()
        .mockResolvedValueOnce(firstStream)
        .mockImplementationOnce(() => {
          expect(firstStop).toHaveBeenCalledTimes(1);
          return Promise.resolve(mainStream);
        }),
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: "videoinput", label: "Back Wide Camera", deviceId: "wide" },
        { kind: "videoinput", label: "Back Telephoto Camera", deviceId: "tele" },
      ]),
    };

    await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(mainStream);

    expect(firstStop).toHaveBeenCalled();
    expect(mediaDevices.getUserMedia).toHaveBeenNthCalledWith(2, {
      video: {
        ...QR_CAMERA_CONSTRAINTS.video,
        deviceId: { exact: "wide" },
      },
    });
  });

  it("reopens the initially working camera when the preferred camera cannot open", async () => {
    // Some phones can open only one rear camera at a time. Release it
    // before switching, then request the original if the main lens fails.
    const firstStop = vi.fn();
    const firstStream = {
      getTracks: () => [{ stop: firstStop }],
      getVideoTracks: () => [{ label: "Back Telephoto Camera", getSettings: () => ({ deviceId: "tele" }) }],
    };
    const reopened = { getTracks: () => [] };
    const mediaDevices = {
      getUserMedia: vi.fn()
        .mockResolvedValueOnce(firstStream)
        .mockRejectedValueOnce(new Error("exact device unavailable"))
        .mockResolvedValueOnce(reopened),
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: "videoinput", label: "Back Wide Camera", deviceId: "wide" },
        { kind: "videoinput", label: "Back Telephoto Camera", deviceId: "tele" },
      ]),
    };

    await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(reopened);
    expect(firstStop).toHaveBeenCalledTimes(1);
    expect(firstStop.mock.invocationCallOrder[0]).toBeLessThan(mediaDevices.getUserMedia.mock.invocationCallOrder[1]);
    expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(3);
    expect(mediaDevices.getUserMedia).toHaveBeenLastCalledWith({ video: {
      ...QR_CAMERA_CONSTRAINTS.video, deviceId: { ideal: "tele" },
    } });
  });

  it("releases the camera immediately on close during lens discovery and never opens the late lens", async () => {
    const controller = new AbortController(), stop = vi.fn();
    let finishListing;
    const mediaDevices = {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }),
      enumerateDevices: vi.fn(() => new Promise(resolve => { finishListing = resolve; })),
    };
    const opening = getPreferredCameraStream(mediaDevices, controller.signal);
    await waitFor(() => expect(finishListing).toBeTypeOf("function"));
    controller.abort();
    expect(stop).toHaveBeenCalledTimes(1);
    finishListing([{ kind: "videoinput", deviceId: "wide", label: "Back Main Camera" }]);
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("uses the granted stream when lens discovery never returns", async () => {
    vi.useFakeTimers();
    try {
      const stream = { getTracks: () => [] };
      const mediaDevices = {
        getUserMedia: vi.fn().mockResolvedValue(stream),
        enumerateDevices: () => new Promise(() => {}),
      };
      // Some browsers defer enumeration until focus returns. Give discovery
      // its full window, then start the preview with the granted stream.
      const ready = vi.fn(value => value);
      const opening = getPreferredCameraStream(mediaDevices).then(ready);
      await vi.advanceTimersByTimeAsync(799);
      expect(ready).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(ready).toHaveBeenCalledExactlyOnceWith(stream);
      await expect(opening).resolves.toBe(stream);
      expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it.each(["preferred", "fallback"])("stops a %s lens granted after close", async lens => {
    const controller = new AbortController(), firstStop = vi.fn(), lateStop = vi.fn();
    let grant;
    const getUserMedia = vi.fn().mockResolvedValueOnce({ getTracks: () => [{ stop: firstStop }] });
    if (lens === "fallback") getUserMedia.mockRejectedValueOnce(new Error("Lens unavailable"));
    getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const opening = getPreferredCameraStream({ getUserMedia, enumerateDevices: async () => [
      { kind: "videoinput", label: "Back Main Camera", deviceId: "wide" },
    ] }, controller.signal);
    await waitFor(() => expect(grant).toBeTypeOf("function"));
    controller.abort();
    grant({ getTracks: () => [{ stop: lateStop }] });
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(firstStop).toHaveBeenCalledTimes(1);
    expect(lateStop).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledTimes(lens === "fallback" ? 3 : 2);
  });

  it("chooses a rear main lens without selecting front, ultrawide, or zoom lenses", () => {
    const wide = { kind: "videoinput", label: "Back Wide Camera", deviceId: "wide" };
    const main = { kind: "videoinput", label: "Rear Main Camera 1x", deviceId: "main" };
    const alternatives = ["Front Main Camera", "Back Ultra Wide Camera", "Back 3x Camera", "Back Telephoto Camera",
      "Rear 10×", "Back Macro", "Back Depth Camera", "Back 0.6 ×"]
      .map(label => ({ kind: "videoinput", label, deviceId: label }));
    expect(findPreferredMainCamera([...alternatives, wide, main])).toBe(main);
    expect(findPreferredMainCamera([...alternatives, wide])).toBe(wide);
    expect(findPreferredMainCamera(alternatives)).toBeNull();
    expect(findPreferredMainCamera([{ kind: "videoinput", label: "", deviceId: "unknown" }])).toBeNull();
  });

  it("selects the focusing rear lens with generic duplicate labels and different device IDs", async () => {
    const label = "Camera, facing back";
    const camera = (id, modes) => ({ kind: "videoinput", deviceId: id, label,
      getCapabilities: () => ({ facingMode: ["environment"], focusMode: modes }) });
    const fixed = camera("second", ["none"]), focusing = camera("first", ["continuous"]);
    const stop = vi.fn();
    const initial = { getVideoTracks: () => [{ label, getSettings: () => ({ deviceId: fixed.deviceId }) }], getTracks: () => [{ stop }] };
    const main = { getVideoTracks: () => [], getTracks: () => [] };
    const mediaDevices = { getUserMedia: vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(main),
      enumerateDevices: async () => [fixed, focusing] };
    await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(main);
    expect(mediaDevices.getUserMedia.mock.calls[1][0].video.deviceId).toEqual({ exact: focusing.deviceId });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("uses browser rear-camera order when lens capabilities are unavailable", () => {
    // For numbered rear cameras, use focus or lighting capabilities when
    // available and keep the working lens when scores tie.
    const first = { kind: "videoinput", deviceId: "opaque-b", label: "camera2 5, facing back",
      getCapabilities: () => { throw new Error("Unavailable"); } };
    const second = { kind: "videoinput", deviceId: "opaque-a", label: "camera2 0, facing back" };
    expect(findPreferredMainCamera([first, second])).toBe(first);
    expect(findPreferredMainCamera([first, second], second.deviceId)).toBe(second);
    const illuminated = { ...second, getCapabilities: () => ({ torch: [false, true] }) };
    expect(findPreferredMainCamera([first, illuminated], first.deviceId)).toBe(illuminated);
    expect(findPreferredMainCamera([{ ...second, label: "", getCapabilities: () => ({ facingMode: ["user"] }) }])).toBeNull();
  });

  it("prefers reported focus and lighting over a generic wide label and keeps the active lens on a tie", () => {
    const wide = { kind: "videoinput", deviceId: "wide", label: "Back Wide Camera" };
    const main = { kind: "videoinput", deviceId: "main", label: "camera2 0, facing back",
      getCapabilities: () => ({ focusMode: ["continuous"], torch: [false, true] }) };
    const other = { ...main, deviceId: "other" };
    expect(findPreferredMainCamera([wide, main], wide.deviceId)).toBe(main);
    expect(findPreferredMainCamera([wide, other, main], main.deviceId)).toBe(main);
    expect(findPreferredMainCamera([wide, main, other], other.deviceId)).toBe(other);
  });

  it("keeps the current main camera without reopening it", async () => {
    const stream = { getVideoTracks: () => [{ getSettings: () => ({ deviceId: "main" }) }] };
    const mediaDevices = {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: "videoinput", label: "Rear Main Camera", deviceId: "main" },
      ]),
    };
    await expect(getPreferredCameraStream(mediaDevices)).resolves.toBe(stream);
    expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("keeps scanning when browsers reject advertised focus controls", async () => {
    const applyConstraints = vi.fn().mockRejectedValue(new Error("not supported"));
    const stream = {
      getVideoTracks: () => [{
        applyConstraints,
        getCapabilities: () => ({ focusMode: ["continuous"] }),
      }],
    };

    await expect(applyContinuousCameraFocus(stream)).resolves.toBeUndefined();
    expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ focusMode: "continuous" }] });
  });
});


describe("QrScanner scan loop decisions", () => {
  it("continues scanning when a QRed QR only decodes to the public QRED.ORG marker", () => {
    expect(qrScanAction(new Uint8ClampedArray(), 0, 0, { data: "QRED.ORG" })).toEqual({ status: "continue" });
  });

  it("stops scanning on a normal binary seal even when there is no UTF-8 text", async () => {
    const { seals } = await createQRedSeals({ content: "HELLO",
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
      publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" });
    const { payloadBytes, version } = createQRedQrData(seals[0]);
    expect(qrScanAction(new Uint8ClampedArray(), 0, 0,
      { data: "", binaryData: payloadBytes, version }, { returnPayload: true }))
      .toEqual({ status: "found", text: seals[0] });
  });

  it("stops scanning on ordinary non-QRed QR content", () => {
    expect(qrScanAction(new Uint8ClampedArray(), 0, 0, { data: "https://example.test" })).toEqual({
      status: "found",
      text: "https://example.test",
    });
  });
});


describe("QrScanner manual photo capture", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete navigator.mediaDevices;
  });

  it("switches to individual-seal scanning without requiring page corners", async () => {
    const stop = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }], getVideoTracks: () => [] }),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    render(<QrScanner collectSeals returnPayload />);
    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    await waitFor(() => expect(document.querySelector("video")?.srcObject).toBeTruthy());
    expect(createLiveScanWorker.mock.calls.at(-1)[0]).toMatchObject({ requirePageQuality: true, sealOnly: false });
    fireEvent.change(screen.getByRole("combobox", { name: "Scan target" }), { target: { value: "seal" } });
    await waitFor(() => expect(createLiveScanWorker.mock.calls.at(-1)[0]).toMatchObject({ requirePageQuality: false, sealOnly: true }));
    expect(document.querySelector(".page-scan-guide-area").hidden).toBe(true);
    expect(stop).toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "Scan target" }), { target: { value: "page" } });
    await waitFor(() => expect(createLiveScanWorker.mock.calls.at(-1)[0]).toMatchObject({ requirePageQuality: true }));
    expect(document.querySelector(".page-scan-guide-area").hidden).toBe(false);
  });

  it("stops and releases the camera when manually loaded pages finish its collection", async () => {
    const stop = vi.fn(), onScanningChange = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }], getVideoTracks: () => [] }),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const props = { collectSeals: true, onScanningChange };
    const view = render(<QrScanner {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    await waitFor(() => expect(document.querySelector("video")?.srcObject).toBeTruthy());
    // Neither loaded page invokes the camera's onScan callback.
    view.rerender(<QrScanner {...props} collectionProgress={{ activeSeal: "page-one", finished: false, pagesCollected: 1 }} />);
    expect(stop).not.toHaveBeenCalled();
    view.rerender(<QrScanner {...props} collectionProgress={{ activeSeal: "page-two", finished: true, pagesCollected: 2 }} />);
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(onScanningChange).toHaveBeenLastCalledWith(false);
    expect(document.querySelector("video")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Scan more pages" }));
    await waitFor(() => expect(document.querySelector("video")?.srcObject).toBeTruthy());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(onScanningChange).toHaveBeenLastCalledWith(true);
  });

  it("turns the primary scanner button into a photo capture button once the camera starts", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new Error("denied")),
      },
    });

    render(React.createElement(QrScanner, { onOpenPdfStampTool: vi.fn() }));

    fireEvent.click(screen.getByRole("button", { name: "Check document" }));

    expect(screen.getByRole("button", { name: "Capture now" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Camera access needed: denied/)).toBeTruthy());
  });

  it("offers manual capture but no empty review before the first page is captured", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockRejectedValue(new Error("denied")),
    } });
    render(<QrScanner collectSeals collectionProgress={{ pagesCollected: 0 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    expect(screen.getByRole("button", { name: "Capture now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check this page now" })).toBeNull();
    await waitFor(() => expect(screen.getByText(/Camera access needed: denied/)).toBeTruthy());
  });

  it("offers a working retry and a photo picker after startup fails", async () => {
    const stop = vi.fn(), onChoosePhoto = vi.fn();
    const getUserMedia = vi.fn().mockRejectedValueOnce(new Error("Camera busy"))
      .mockResolvedValueOnce({ getTracks: () => [{ stop }] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    render(<QrScanner onChoosePhoto={onChoosePhoto} />);
    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry camera" }));
    await waitFor(() => expect(document.querySelector("video")?.srcObject).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose photo" }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(onChoosePhoto).toHaveBeenCalledTimes(1);
  });

  it("offers the flashlight on the active lens and switches it only on request", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
      getVideoTracks: () => [{
        applyConstraints,
        getCapabilities: () => ({ torch: true }),
      }],
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

    render(React.createElement(QrScanner, { onOpenPdfStampTool: vi.fn() }));

    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    const light = await screen.findByRole("button", { name: "Flashlight off" });
    expect(applyConstraints).not.toHaveBeenCalled();
    fireEvent.click(light);
    await screen.findByRole("button", { name: "Flashlight on" });
    expect(applyConstraints).toHaveBeenCalledWith({ torch: { exact: true }, advanced: [] });
    fireEvent.click(light);
    await screen.findByRole("button", { name: "Flashlight off" });
    play.mockRestore();
  });


  it("keeps the stalled-frame guidance visible after a manual capture timeout", async () => {
    let animationFrameCallback = null;
    const requestAnimationFrameSpy = vi.spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((callback) => {
        animationFrameCallback = callback;
        return 1;
      });
    const cancelAnimationFrameSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    // Set the clock before the first frame; moving it backwards after mount
    // can leave the scanner waiting for a throttle timer from the real clock.
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
      getVideoTracks: () => [{ getCapabilities: () => ({}) }],
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

    render(React.createElement(QrScanner, { onOpenPdfStampTool: vi.fn() }));
    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    await act(async () => {
      await Promise.resolve();
    });

    now.mockReturnValue(1000);
    fireEvent.click(screen.getByRole("button", { name: "Capture now" }));
    expect(screen.getByRole("status", { name: /Camera is preparing the photo/ })).toBeTruthy();

    now.mockReturnValue(1000 + MANUAL_CAPTURE_PENDING_TIMEOUT_MS);
    await act(async () => {
      animationFrameCallback(performance.now());
    });

    expect(screen.getByRole("status", { name: /not delivering photo frames yet/ })).toBeTruthy();

    now.mockReturnValue(1000 + MANUAL_CAPTURE_PENDING_TIMEOUT_MS + 500);
    await act(async () => {
      animationFrameCallback(performance.now());
    });

    expect(screen.getByRole("status", { name: /not delivering photo frames yet/ })).toBeTruthy();
    expect(screen.queryByRole("status", { name: /Camera is preparing the photo/ })).toBeNull();

    play.mockRestore();
    now.mockRestore();
    requestAnimationFrameSpy.mockRestore();
    cancelAnimationFrameSpy.mockRestore();
  });

  it("shows a loading indicator while the camera is starting", () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(() => new Promise(() => {})),
      },
    });

    render(React.createElement(QrScanner, { onOpenPdfStampTool: vi.fn() }));

    fireEvent.click(screen.getByRole("button", { name: "Check document" }));

    expect(screen.getByRole("status", { name: /Starting camera/ })).toBeTruthy();
  });

  // Reset queued live results before replacing their frame with a still photo,
  // then preserve that photograph until its worker result has been collected.
  it.each(["finish", "close", "resume"])("preserves the manual frame while decoding and handles %s", async outcome => {
    let nextFrame, finish;
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(callback => { nextFrame = callback; return 1; });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const stop = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }], getVideoTracks: () => [] }),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const context = { drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(320 * 240 * 4) }) };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
    vi.mocked(jsQR).mockReturnValue(null);
    vi.mocked(scanPhotoInWorker).mockReset().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const onSealDetected = vi.fn();
    render(<QrScanner onSealDetected={onSealDetected} returnPayload />);
    fireEvent.click(screen.getByRole("button", { name: "Check document" }));
    await waitFor(() => expect(nextFrame).toBeTypeOf("function"));
    Object.defineProperties(document.querySelector("video"), {
      readyState: { value: 2 }, videoWidth: { value: 320 }, videoHeight: { value: 240 },
    });
    act(() => { now += 500; nextFrame(); });
    const live = createLiveScanWorker.mock.results.at(-1).value;
    expect(live.scan).toHaveBeenCalledTimes(1);
    const liveDraws = context.drawImage.mock.calls.length;
    act(() => { now += 500; nextFrame(); });
    expect(context.drawImage).toHaveBeenCalledTimes(liveDraws);
    fireEvent.click(screen.getByRole("button", { name: "Capture now" }));
    expect(screen.getByRole("button", { name: "Cancel and resume camera" }).disabled).toBe(false);
    expect(screen.getByText("Reading photo…")).toBeTruthy();
    expect(screen.getByRole("progressbar").hasAttribute("value")).toBe(false);
    expect(createLiveScanWorker.mock.results.at(-1).value.reset).toHaveBeenCalledTimes(1);
    const canvas = document.querySelector("canvas");
    const draws = context.drawImage.mock.calls.length;
    act(() => { now += 500; nextFrame(); });
    expect(context.drawImage).toHaveBeenCalledTimes(draws);
    const signal = scanPhotoInWorker.mock.calls[0][1].signal;
    if (outcome === "close") {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(signal.aborted).toBe(true);
      expect(screen.getByRole("button", { name: "Check document" }).disabled).toBe(false);
    } else if (outcome === "resume") {
      fireEvent.click(screen.getByRole("button", { name: "Cancel and resume camera" }));
      expect(signal.aborted).toBe(true);
      expect(screen.getByRole("button", { name: "Capture now" }).disabled).toBe(false);
      act(() => { now += 500; nextFrame(); });
      expect(context.drawImage).toHaveBeenCalledTimes(draws + 1);
      expect(live.scan).toHaveBeenCalledTimes(2);
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
    }
    await act(async () => finish({ status: "found", text: "https://example.test" }));
    if (outcome !== "finish") {
      expect(onSealDetected).not.toHaveBeenCalled();
      if (outcome === "close") fireEvent.click(screen.getByRole("button", { name: "Check document" }));
      expect(scanPhotoInWorker).toHaveBeenCalledTimes(1);
    } else {
      expect(onSealDetected).toHaveBeenCalledWith("https://example.test", canvas);
      expect(screen.getByRole("button", { name: "Scan more pages" }).disabled).toBe(false);
    }
    expect(stop).toHaveBeenCalledTimes(outcome === "resume" ? 0 : 1);
  });
});


describe("decodeCanvasFrame", () => {
  afterEach(() => {
    vi.mocked(jsQR).mockReset();
  });

  function frame({ readyState = 2, width = 320, height = 240 } = {}) {
    const imageData = { data: new Uint8ClampedArray(width * height * 4) };
    // A one-level color difference keeps manual captures on the path to the mocked readers.
    imageData.data[0] = 1;
    const ctx = { drawImage: vi.fn(), getImageData: vi.fn(() => imageData) };
    const canvas = { width, height, getContext: vi.fn(() => ctx) };
    const video = { readyState, videoWidth: width, videoHeight: height };
    return { canvas, ctx, video };
  }

  it("reports manual captures as pending until a camera frame is available", () => {
    const { canvas, video } = frame({ readyState: 1 });
    video.videoWidth = 0;
    video.videoHeight = 0;

    expect(isCameraFrameReady(video, canvas)).toBe(false);
    expect(decodeCanvasFrame(video, canvas, { manual: true })).toEqual({
      status: "pending",
      message: "Camera is preparing the photo. Hold steady…",
    });
    expect(jsQR).not.toHaveBeenCalled();
  });

  it("explains when a manual capture waits too long for camera frames", () => {
    const startedAt = 1000;

    expect(manualCapturePendingAction(startedAt, startedAt + MANUAL_CAPTURE_PENDING_TIMEOUT_MS - 1)).toBeNull();
    expect(manualCapturePendingAction(startedAt, startedAt + MANUAL_CAPTURE_PENDING_TIMEOUT_MS)).toEqual({
      status: "feedback",
      message: "The camera is open, but this browser is not delivering photo frames yet. Wait a moment, then try Capture now again; if this keeps happening, close and reopen the scanner or check camera permissions.",
    });
  });

  it("accepts camera frames once current frame data is available", () => {
    const { canvas, ctx, video } = frame({ readyState: 2 });
    vi.mocked(jsQR).mockReturnValue({ data: "https://example.test" });

    expect(decodeCanvasFrame(video, canvas)).toEqual({ status: "found", text: "https://example.test" });
    expect(ctx.drawImage).toHaveBeenCalledWith(video, 0, 0, 320, 240);
    expect(ctx.getImageData).toHaveBeenCalledWith(0, 0, 320, 240);
    expect(jsQR).toHaveBeenCalledWith(expect.any(Uint8ClampedArray), 320, 240, expect.any(Object));
  });

  it("returns all four page-aligned watermark chunks from one manual camera capture", () => {
    const { canvas, video } = frame();
    const texts = ["chunk-1", "chunk-2", "chunk-3", "chunk-4"];
    vi.mocked(scanPageAlignedImage).mockReturnValueOnce(texts.map(seal => ({ seal })));
    expect(decodeCanvasFrame(video, canvas, { manual: true, returnPayload: true }))
      .toEqual({ status: "found-multiple", texts });
    expect(scanPageAlignedImage).toHaveBeenCalledTimes(1);
    expect(jsQR).toHaveBeenCalledTimes(2); // Bounded watermark and ordinary previews before page recovery.
  });

  it("delivers every live-page chunk before a different camera frame replaces its photo", async () => {
    const { seals } = await createQRedSeals({
      privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
      publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q",
      content: "Camera frame ownership. ".repeat(180), encodingStrategy: "plaintext",
      timestamp: "2026-10-31T12:00:00Z",
      pageContext: { pageNumber: 1, pageCount: 1 }, preferFourQrPage: true,
    });
    expect(seals).toHaveLength(4);
    const { canvas, ctx, video } = frame();
    vi.mocked(jsQR).mockReturnValue(null);
    vi.mocked(scanPageAlignedImage).mockClear().mockReturnValueOnce(seals.map(seal => {
      const { payloadBytes, version } = createQRedQrData(seal);
      return { seal, code: { data: "", binaryData: Array.from(payloadBytes), version, pageAligned: true } };
    }));
    const scanQrFrame = createQrFrameScanner();
    let action;
    for (let i = 0; i < 20; i++) {
      action = decodeCanvasFrame(video, canvas, { scanQrFrame, returnPayload: true });
      if (action.status !== "continue") break;
    }
    expect(action).toEqual({ status: "found-multiple", texts: seals });
    // The next video frame is unrelated. No payload from the old frame may
    // be emitted against this canvas and offered as its comparison photo.
    ctx.getImageData.mockReturnValue({ data: new Uint8ClampedArray(320 * 240 * 4).fill(255) });
    expect(decodeCanvasFrame(video, canvas, { scanQrFrame, returnPayload: true }))
      .toEqual({ status: "continue" });
    // The successful route is retried against the new frame, without carrying
    // over any of the previous frame's payloads or comparison photo.
    expect(scanPageAlignedImage).toHaveBeenCalledTimes(2);
    expect(scanPageAlignedImage).toHaveBeenCalledWith(
      expect.objectContaining({ width: 320, height: 240 }), { deep: false });
  });

  it("gives manual photo feedback when no QR is found", () => {
    const { canvas, video } = frame();
    vi.mocked(jsQR).mockReturnValue(null);

    expect(decodeCanvasFrame(video, canvas, { manual: true })).toEqual({
      status: "feedback",
      message: "No readable seal found. Include all four page corners against a contrasting background, hold steady, and avoid glare. For footer seals, try framing the individual QR instead.",
    });
    expect(jsQR.mock.calls.length).toBeGreaterThan(1);
    expect(jsQR.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it("runs only one decode per automatic frame while keeping manual capture independent", () => {
    const { canvas, video } = frame();
    const scanQrFrame = createQrFrameScanner();
    vi.mocked(jsQR).mockReturnValue(null);
    for (let index = 0; index < 4; index += 1) {
      expect(decodeCanvasFrame(video, canvas, { scanQrFrame })).toEqual({ status: "continue" });
      expect(jsQR).toHaveBeenCalledTimes(index + 1);
    }
    const liveScanner = vi.fn(scanQrFrame);
    vi.mocked(jsQR).mockClear();
    decodeCanvasFrame(video, canvas, { manual: true, scanQrFrame: liveScanner });
    expect(liveScanner).not.toHaveBeenCalled();
    expect(jsQR.mock.calls.length).toBeGreaterThan(1);
    expect(jsQR.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it("gives manual photo feedback for a navigation QR", () => {
    const { canvas, video } = frame();
    vi.mocked(jsQR).mockReturnValue({ data: "QRED.ORG" });

    expect(decodeCanvasFrame(video, canvas, { manual: true })).toEqual({
      status: "feedback",
      message: "That code opens qred.org. Include the full printed page against a contrasting background for its pale watermark, or frame an individual larger footer seal.",
    });
  });

  it.each(["https://qred.org/", "HTTPS://QRED.ORG"])(
    "keeps looking for a watermark after seeing navigation code %s", url => {
      const { canvas, video } = frame();
      vi.mocked(jsQR).mockReturnValue({ data: url });
      expect(decodeCanvasFrame(video, canvas)).toEqual({ status: "continue" });
      expect(decodeCanvasFrame(video, canvas, { manual: true })).toMatchObject({
        status: "feedback", message: expect.stringContaining("pale watermark"),
      });
    },
  );
});

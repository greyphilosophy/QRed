import { isHealthCardScan } from "./qrPayload.js";
import { createLiveScanWorker, preparePhotoScanner, scanPhotoInWorker } from "./photoScanClient.js";
import { startCameraSession } from "./cameraSession.js";
import { readCameraFrame, canCaptureCameraPhoto, captureCameraPhoto, readCameraPhotoFile,
  cameraFrameDiagnostic, cameraCaptureFeedback, cameraPhotoFailure, pauseAfterCapture, cameraCaptureContext } from "./cameraPhoto.js";

export const MANUAL_CAPTURE_PENDING_TIMEOUT_MS = 4000;

export function isCameraFrameReady(video, canvas) {
  return Boolean(video && canvas && video.readyState >= 2 && video.videoWidth && video.videoHeight);
}

export function manualCapturePendingAction(startedAt, now = performance.now()) {
  if (typeof startedAt !== "number") return null;
  if (now - startedAt < MANUAL_CAPTURE_PENDING_TIMEOUT_MS) return null;
  return {
    status: "feedback",
    message: "The camera is open, but this browser is not delivering photo frames yet. Wait a moment, then try Capture now again; if this keeps happening, close and reopen the scanner or check camera permissions.",
  };
}

export function captureCameraFrame(video, canvas, options) {
  if (!isCameraFrameReady(video, canvas)) return null;
  const pixels = readCameraFrame(video, canvas, options);
  return pixels && { data: pixels.data, width: canvas.width, height: canvas.height };
}

export function startCameraCaptureCoordinator({ video, canvas, lightButton, framingSelect, progress,
  getPublicKey, returnPayload, autoCapture, sealOnly, diagnosticReport,
  onScan, onReadingPhoto, onReady, onFeedback, onQuality, onCameraError }) {
  let stopped = false;
  let pendingManualCapture = false, pendingManualCaptureStartedAt = null;
  let photoScan = null, cameraReady = false;

  function markCameraReady(ready) {
    if (cameraReady === ready) return;
    cameraReady = ready;
    onReady(ready);
  }

  const seen = new Set();
  let activeProgress = null;
  let captureReported = false;
  let processingCapture = false;
  let captureDiagnostic = null;
  let lastQuality = null;
  let autoPaused = false;
  let camera;
  preparePhotoScanner();
  const liveScan = createLiveScanWorker({
    returnPayload, getPublicKey,
    requirePageQuality: autoCapture, sealOnly,
    onQuality: quality => {
      if (stopped) return;
      lastQuality = { state: quality.state };
      onQuality(quality);
      if (!quality.ready && captureReported) { captureReported = false; onFeedback(null); }
    },
    onCaptured: ({ captureOnly } = {}) => {
      if (stopped || autoPaused) return;
      if (captureOnly) { capturePhoto(true); return; }
      processingCapture = true;
      captureDiagnostic = cameraFrameDiagnostic(canvas);
      activeProgress = progress.begin("captured");
      onFeedback(null);
      onReadingPhoto(true);
    },
    onStage: stage => {
      if (stopped) return;
      activeProgress?.stage(stage);
      diagnosticReport?.recordStage(stage);
    },
    onResult: action => {
      if (stopped) return;
      if (processingCapture) activeProgress?.stop();
      if (processingCapture) { processingCapture = false; onReadingPhoto(false); }
      handleScanAction(action);
    },
    onError: error => {
      if (stopped) return;
      diagnosticReport?.recordError("scan-worker");
      activeProgress?.stop();
      processingCapture = false;
      onReadingPhoto(false);
      camera.stop();
      onCameraError(error.message);
    },
  });

  function handleScanAction(scanAction, photo) {
    if (stopped) return false;
    diagnosticReport?.recordResult(scanAction);
    scanAction = cameraCaptureFeedback(scanAction, captureDiagnostic);
    const failure = scanAction.timedOut || scanAction.status === "feedback" ? { photo } : null;
    const report = message => onFeedback(message, failure);
    if (scanAction.status === "found-multiple") {
      captureReported = true;
      let shouldStop = false, added = false;
      const readings = isHealthCardScan(scanAction.texts) ? [scanAction.texts] : scanAction.texts;
      for (const text of readings) {
        if (seen.has(text)) continue;
        seen.add(text);
        added = true;
        // All chunks share the same captured page photograph.
        if (!onScan(text, canvas)) { shouldStop = true; break; }
      }
      report(scanAction.timedOut ? scanAction.message
        : added ? (sealOnly ? "Seals collected. Show another seal." : "Page captured. Show the next page.")
        : (sealOnly ? "These seals are already collected. Show another seal." : "This page is already captured. Show the next page."));
      if (added && typeof navigator.vibrate === "function") navigator.vibrate(80);
      if (shouldStop) { camera.stop(); return true; }
      return false;
    }
    if (scanAction.status === "found") {
      captureReported = true;
      if (seen.has(scanAction.text)) { report(sealOnly ? "This seal is already collected. Show another seal." : "This page is already captured. Show the next page."); return false; }
      seen.add(scanAction.text);
      const keepScanning = onScan(scanAction.text, canvas);
      if (typeof navigator.vibrate === "function") navigator.vibrate(80);
      report(sealOnly ? "Seal collected. Show another seal." : "Page captured. Show the next page.");
      if (keepScanning) return false;
      camera.stop();
      return true;
    }
    if (scanAction.status === "feedback") {
      report(scanAction.message);
    }
    if (scanAction.status === "pending") {
      pendingManualCapture = true;
      pendingManualCaptureStartedAt ??= performance.now();
      onFeedback(scanAction.message);
      markCameraReady(false);
    }
    return false;
  }

  async function capturePhoto(preserveGate = false, file) {
    if (stopped || photoScan) return;
    captureReported = false;
    if (!preserveGate) liveScan.reset();
    captureDiagnostic = null;
    autoPaused = false;
    activeProgress?.stop();
    const attemptProgress = progress.begin(file ? "opening" : "capturing");
    activeProgress = attemptProgress;
    const controller = new AbortController();
    photoScan = controller;
    const current = () => !stopped && photoScan === controller && !controller.signal.aborted;
    let image, nativeBlob;
    try {
      const ready = isCameraFrameReady(video, canvas);
      const fallbackFrame = !file && ready && !autoCapture ? captureCameraFrame(video, canvas) : null;
      if (!file && (!ready || (!autoCapture && !fallbackFrame))) {
        handleScanAction({ status: "pending", message: "Camera is preparing the photo. Hold steady…" });
        return;
      }
      pendingManualCapture = false;
      pendingManualCaptureStartedAt = null;
      if (!file) markCameraReady(true);
      onReadingPhoto(true);
      onFeedback(null);
      const preview = { width: video.videoWidth, height: video.videoHeight };
      const captureContext = file ? {} : cameraCaptureContext(preview, preserveGate, lastQuality);
      captureDiagnostic = file ? null : cameraFrameDiagnostic(preview);
      const options = {
        captureContext,
        signal: controller.signal, requireHighResolution: autoCapture, onPhotoTaken: attemptProgress.photoReady,
        onPhotoBlob: blob => { nativeBlob = blob; },
        onDiagnostic: diagnostic => {
          if (current()) captureDiagnostic = { ...diagnostic, ...captureContext };
        },
      };
      let still;
      if (file) still = await readCameraPhotoFile(file, canvas, options);
      else if (canCaptureCameraPhoto(video)) still = await captureCameraPhoto(video, canvas, options);
      if (!current()) return;
      image = still || fallbackFrame;
      let action;
      if (image) {
        attemptProgress.photoReady();
        action = await scanPhotoInWorker(image, {
          returnPayload, publicKey: getPublicKey(), sealOnly, signal: controller.signal,
          onStage: stage => { attemptProgress.stage(stage); diagnosticReport?.recordStage(stage); },
        });
        if (!current()) return;
      } else {
        action = cameraPhotoFailure(captureDiagnostic);
      }
      autoPaused = autoCapture && pauseAfterCapture(action, preserveGate);
      handleScanAction(action, nativeBlob);
    } catch (error) {
      if (!current() || error.name === "AbortError") return;
      diagnosticReport?.recordError("capture");
      pendingManualCapture = false;
      pendingManualCaptureStartedAt = null;
      autoPaused = autoCapture && pauseAfterCapture(null, preserveGate);
      onFeedback(image ? error.message : "The camera frame could not be read. Try Capture now again, or choose a photo.", { photo: nativeBlob });
    } finally {
      attemptProgress.stop();
      if (photoScan === controller) {
        photoScan = null;
        onReadingPhoto(false);
      }
    }
  }
  function capture() {
    if (stopped) return;
    activeProgress?.stop();
    if (processingCapture) {
      processingCapture = false; liveScan.reset();
      onReadingPhoto(false); onFeedback(null); onQuality(null);
      return;
    }
    if (!photoScan) { capturePhoto(); return; }
    const controller = photoScan;
    photoScan = null;
    controller.abort();
    onReadingPhoto(false);
    onFeedback(null);
  }

  function scanFrame() {
    if (stopped) return;
    const frameReady = isCameraFrameReady(video, canvas);
    if (frameReady) markCameraReady(true);
    if (photoScan || autoPaused) return;
    if (pendingManualCapture && frameReady) { capturePhoto(); return; }
    const timeout = pendingManualCapture
      ? manualCapturePendingAction(pendingManualCaptureStartedAt) : null;
    if (timeout) {
      pendingManualCapture = false;
      pendingManualCaptureStartedAt = null;
    }
    if (timeout) { handleScanAction(timeout); return; }
    if (!frameReady || liveScan.busy) return;
    const image = captureCameraFrame(video, canvas, { forGuidance: autoCapture });
    if (image) liveScan.scan(image, { captureOnly: autoCapture || canCaptureCameraPhoto(video) });
  }

  camera = startCameraSession({
    video, lightButton, framingSelect,
    onPhonePhoto: file => capturePhoto(false, file),
    progress,
    onStream: stream => {
      if (stopped || stream) return;
      markCameraReady(false);
      if (!photoScan && !processingCapture) liveScan.reset();
    },
    onFrame: scanFrame,
    onError: (error, stage) => {
      if (stopped) return;
      diagnosticReport?.recordError("camera");
      if (!processingCapture) liveScan.stop();
      if (stage === "access" && error.name === "NotFoundError") {
        onCameraError("No camera was found on this device.");
      } else if (stage === "access" && !navigator.mediaDevices?.getUserMedia) {
        onCameraError("Camera access is unavailable in this browser.");
      } else {
        onCameraError((stage === "access" ? "Camera access needed: " : "Camera preview could not start: ")
          + (error.message || "environment camera"));
      }
    },
  });

  function stop() {
    if (stopped) return;
    stopped = true;
    progress.clear();
    pendingManualCapture = false;
    pendingManualCaptureStartedAt = null;
    cameraReady = false;
    const controller = photoScan;
    photoScan = null;
    controller?.abort();
    onReadingPhoto(false);
    camera.stop();
    liveScan.stop();
    if (canvas) canvas.width = canvas.height = 0;
  }

  return { capture, stop };
}

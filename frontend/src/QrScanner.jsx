import React, { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { scanQrImage } from "./qr/scanQrImage.js";
import { isHealthCardScan, isMdocEngagement, isCredentialText } from "./qr/qrPayload.js";
import { decodeSeal } from "./qredVerifier.js";
import { decodePhoto, qrFrameAction } from "./qr/decodePhoto.js";
import { captureCameraFrame, startCameraCaptureCoordinator } from "./qr/cameraCaptureCoordinator.js";
export { MANUAL_CAPTURE_PENDING_TIMEOUT_MS, isCameraFrameReady, manualCapturePendingAction, captureCameraFrame } from "./qr/cameraCaptureCoordinator.js";
export { QR_CAMERA_CONSTRAINTS, findPreferredMainCamera, getPreferredCameraStream,
  applyCameraQualityControls, applyContinuousCameraFocus } from "./qr/cameraControls.js";
export { qrScanAction } from "./qr/decodePhoto.js";
import { observePageScanGuide } from "./qr/pageScanGuide.js";
import { CameraCaptureNotice, PhotoScanProgress, usePhotoScanProgress } from "./qr/PhotoScanProgress.jsx";
import { downloadCameraPhoto } from "./qr/cameraPhoto.js";
import { QRedMark } from "./AppIcon.jsx";
import { createScanDiagnosticReport, downloadScanDiagnosticReport, scanDiagnosticModeEnabled } from "./qr/scanDiagnosticReport.js";
import "./qrScanner.css";
import "./qr/cameraLight.css";

/**
 * QrScanner — Camera-based QR code scanner that can scan ANY QR code and
 * display its raw contents.
 *
 * Three states:
 * 1. Idle — prepares text checking, then opens the camera on user request
 * 2. Scanning — camera feed + worker decoding; collection mode waits for all pages
 * 3. Result — shows collection progress and can resume scanning
 */
export function QrScanner({ onOpenPdfStampTool, pdfStampToolOpen = false, onSealDetected, publicKey = "", returnPayload = false, resultPanel,
  collectSeals = false, collectionProgress, beforeScan, onScanningChange, onChoosePhoto, completionNotice = "", controlsRef,
  autoStart = false, compact = false, onClose, onReview }) {
  const [mode, setMode] = useState("idle"); // "idle" | "scanning" | "result"
  const developerDiagnostics = scanDiagnosticModeEnabled();
  const diagnosticReportRef = useRef(null);
  if (developerDiagnostics && !diagnosticReportRef.current) diagnosticReportRef.current = createScanDiagnosticReport();
  const [scannedText, setScannedText] = useState(null);
  const [captureRequest, setCaptureRequest] = useState(0);
  const [scanTarget, setScanTarget] = useState("page");
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const [preparing, setPreparing] = useState(false), [preparationError, setPreparationError] = useState("");
  const startGeneration = useRef(0);
  const startingCollection = useRef(null);
  const reviewRequested = useRef(false);
  const startButton = useRef(null);
  const scanningChange = useRef(onScanningChange);
  scanningChange.current = onScanningChange;
  useEffect(() => () => {
    startGeneration.current++;
    scanningChange.current?.(false);
  }, []);
  useEffect(() => { if (completionNotice) startButton.current?.focus(); }, [completionNotice]);
  useEffect(() => { onScanningChange?.(mode === "scanning"); }, [mode, onScanningChange]);
  const handleScan = useCallback((text, frame) => {
    onSealDetected?.(text, frame);
    if (collectSeals && (isHealthCardScan(text) || isCredentialText(text) || isMdocEngagement(text))) {
      reviewRequested.current = true;
      setMode("result");
      onReview?.();
      return false;
    }
    setScannedText(isHealthCardScan(text) ? "Open the main QRed app to check this SMART Health Card." : text);
    const keepScanning = collectSeals && Boolean(decodeSeal(text));
    if (!keepScanning) setMode("result");
    return keepScanning;
  }, [onSealDetected, collectSeals, onReview]);

  useEffect(() => {
    // A file or PDF can finish the same collection while the camera is open.
    // Stop from collection state, not from the last camera-only callback.
    // Starting another scan after a finished collection must still be possible.
    if (mode === "scanning" && !reviewRequested.current && collectSeals && collectionProgress?.finished
      && (!startingCollection.current?.finished
        || startingCollection.current.activeSeal !== collectionProgress.activeSeal)) {
      reviewRequested.current = true;
      setMode("result");
      onReview?.();
    }
  }, [mode, collectSeals, collectionProgress, onReview]);

  const captureLabel = readingPhoto ? "Cancel and resume camera" : cameraFailed ? "Retry camera" : "Capture now";
  const scanButtonLabel = preparing ? (compact ? "Preparing camera…" : "Preparing check…") : mode === "scanning" ? captureLabel
    : mode === "result" ? "Scan more pages" : compact ? (preparationError ? "Retry camera" : "Start camera") : "Check document";
  function closeScanner() {
    reviewRequested.current = true;
    startGeneration.current++;
    setPreparing(false);
    setPreparationError("");
    setMode("idle");
    onClose?.();
  }
  function reviewPages() {
    if (reviewRequested.current) return;
    reviewRequested.current = true;
    startGeneration.current++;
    setPreparing(false);
    setMode("result");
    if (onReview) onReview();
    else document.getElementById("document-check")?.scrollIntoView?.({ behavior: "smooth" });
  }
  function chooseSavedPhoto(browseFiles) {
    reviewRequested.current = true;
    startGeneration.current++;
    setPreparing(false);
    setMode("idle");
    onChoosePhoto(browseFiles);
  }
  async function startScan() {
    if (mode === "scanning" || preparing) return;
    const generation = ++startGeneration.current;
    if (beforeScan) {
      setPreparing(true); setPreparationError("");
      try { await beforeScan(); }
      catch (error) { if (generation === startGeneration.current) { setPreparing(false); setPreparationError(error.message); } return; }
      if (generation !== startGeneration.current) return;
      setPreparing(false);
    }
    startingCollection.current = collectionProgress;
    reviewRequested.current = false;
    setScannedText(null);
    setCaptureRequest(0);
    setCameraFailed(false);
    setMode("scanning");
  }
  const autoStarted = useRef(false);
  const startScanRef = useRef(startScan);
  startScanRef.current = startScan;
  useEffect(() => {
    if (!autoStart || autoStarted.current) return;
    let active = true;
    Promise.resolve().then(() => {
      if (!active || autoStarted.current) return;
      autoStarted.current = true;
      startScanRef.current();
    });
    return () => { active = false; };
  }, [autoStart]);
  useImperativeHandle(controlsRef, () => ({
    start() {
      startButton.current?.closest(".ar-display")?.scrollIntoView?.({ block: "start" });
      startButton.current?.focus({ preventScroll: true });
      return startScan();
    },
    choosePhoto: chooseSavedPhoto,
  }));
  const offerFileFallback = mode === "scanning" && cameraFailed && !readingPhoto && onChoosePhoto;
  const controls = React.createElement("div", { className: "ar-controls" },
    offerFileFallback ? React.createElement("button", {
      className: "ar-button ar-button-primary", type: "button", onClick: () => chooseSavedPhoto(true),
    }, "Browse files") : null,
    React.createElement("button", {
      className: offerFileFallback ? "ar-button ar-button-secondary" : "ar-button ar-button-primary",
      ref: startButton,
      "aria-describedby": completionNotice ? "check-clear-note" : undefined,
      disabled: preparing,
      onClick: async () => {
        if (mode === "scanning") {
          if (cameraFailed && !readingPhoto) {
            setCameraFailed(false);
            setCaptureRequest(0);
            setCameraAttempt(attempt => attempt + 1);
          } else setCaptureRequest((request) => request + 1);
          return;
        }
        await startScan();
      },
    }, scanButtonLabel),
    mode === "scanning" && collectSeals && collectionProgress?.pagesCollected > 0 ? React.createElement("button", {
      className: "ar-button ar-button-secondary", onClick: reviewPages,
    }, collectionProgress?.pagesCollected > 1 ? "Check captured pages now" : "Check this page now") : null,
    mode === "scanning" && onChoosePhoto && !offerFileFallback ? React.createElement("button", {
      className: "ar-button ar-button-secondary", onClick: () => chooseSavedPhoto(false),
    }, "Choose photo") : null,
    onOpenPdfStampTool && !compact && mode !== "scanning" ? React.createElement("button", {
      "aria-label": "Seal PDF",
      "aria-controls": "pdf-stamp-tool",
      "aria-expanded": pdfStampToolOpen,
      className: "ar-button ar-button-secondary",
      onClick: onOpenPdfStampTool,
      type: "button",
    },
      React.createElement(QRedMark, { size: 20 }),
      React.createElement("span", null, "Seal PDF")
    ) : null,
    onChoosePhoto && !offerFileFallback ? React.createElement("button", {
      className: "ar-button ar-button-secondary", type: "button", onClick: () => chooseSavedPhoto(true),
    }, "Browse files") : null,
    developerDiagnostics ? React.createElement("button", {
      className: "ar-button ar-button-secondary", type: "button",
      onClick: () => downloadScanDiagnosticReport(diagnosticReportRef.current),
    }, "Download scan diagnostics") : null,
    compact && mode !== "scanning" && onClose ? React.createElement("button", {
      className: "ar-button ar-button-secondary", type: "button", onClick: closeScanner,
    }, "Close") : null
  );

  if (mode === "result") {
    return React.createElement("section", { className: "ar-display ar-display-result", "aria-label": "QRed AR scanner" },
      resultPanel ?? React.createElement(ResultPanel, { scannedText }),
      controls
    );
  }

  if (mode === "scanning") {
    return React.createElement("section", { className: "ar-display ar-display-scanning", "aria-label": "QRed AR scanner" },
      React.createElement(ScannerView, {
        key: cameraAttempt,
        onCameraFailed: setCameraFailed,
        captureButton: startButton,
        onScan: handleScan,
        onClose: closeScanner,
        captureRequest,
        onReadingPhoto: setReadingPhoto,
        returnPayload, publicKey,
        autoCapture: collectSeals && scanTarget === "page",
        sealOnly: collectSeals && scanTarget === "seal",
        scanTarget: collectSeals ? scanTarget : null,
        onScanTargetChange: setScanTarget,
        diagnosticReport: developerDiagnostics ? diagnosticReportRef.current : null,
      }),
      collectionProgress ? React.createElement("p", { className: "ar-collection-progress", role: "status", "aria-live": "polite" }, collectionProgress.message) : null,
      controls
    );
  }

  if (compact) {
    return React.createElement("section", { className: "ar-display ar-display-idle ar-display-compact", "aria-label": "Camera" },
      React.createElement("div", { className: "ar-camera-start" },
        React.createElement("h2", null, "Camera"),
        preparing ? React.createElement("p", { role: "status", "aria-live": "polite" }, "Preparing document check…")
          : !preparationError ? React.createElement("p", null, "Open the camera to check a document.") : null,
        completionNotice ? React.createElement("p", { id: "check-clear-note", role: "status" }, completionNotice) : null,
        preparationError ? React.createElement("p", { role: "alert" }, preparationError + " Try again while connected.") : null
      ),
      controls
    );
  }

  return React.createElement("section", { className: "ar-display ar-display-idle", "aria-label": "QRed AR scanner" },
    React.createElement("div", { className: "ar-idle" },
      React.createElement("div", { className: "ar-reticle", "aria-hidden": "true" },
        React.createElement("span", null),
        React.createElement("span", null),
        React.createElement("span", null),
        React.createElement("span", null)
      ),
      React.createElement("div", { className: "ar-copy" },
        React.createElement("p", { className: "eyebrow" }, "QRed AR verifier"),
        React.createElement("h1", null, "Check a printed document"),
        React.createElement("p", null, "Frame the whole page and hold steady, or choose Individual seal to scan a large QR up close."),
        React.createElement("p", { className: "camera-privacy" }, "Camera photos stay on this device. Use Browse files to open a photo or scan ZIP from Downloads."),
        completionNotice ? React.createElement("p", { id: "check-clear-note", role: "status" }, completionNotice) : null,
        preparationError ? React.createElement("p", { role: "alert" }, preparationError + " Try Check document again while connected.") : null
      )
    ),
    controls
  );
}

function ResultPanel({ scannedText }) {
  return React.createElement("div", { className: "ar-result-panel" },
    React.createElement("h2", null, "QR Code Content"),
    React.createElement("div", { className: "doc-text" }, scannedText)
  );
}

export function decodeCanvasFrame(video, canvas, options = {}) {
  const image = captureCameraFrame(video, canvas);
  if (!image) return options.manual
    ? { status: "pending", message: "Camera is preparing the photo. Hold steady…" }
    : { status: "continue" };
  // Synchronous entry point retained for decoder tests. The UI sends both
  // live frames and explicit still captures to their background workers.
  if (options.manual) return decodePhoto(image, options);
  const { data, width, height } = image;
  const code = options.scanQrFrame ? options.scanQrFrame(data, width, height)
    : scanQrImage(data, width, height, { tryRescaling: false });
  return qrFrameAction(image, code, options);
}

function ScannerView({ onScan, onClose, onCameraFailed, captureButton, captureRequest, onReadingPhoto, returnPayload, publicKey, autoCapture, sealOnly = false, scanTarget, onScanTargetChange, diagnosticReport }) {
  const publicKeyRef = useRef(publicKey);
  publicKeyRef.current = publicKey;
  const progress = usePhotoScanProgress();
  const progressSnapshot = useSyncExternalStore(progress.subscribe, progress.getSnapshot, progress.getSnapshot);
  const videoRef = useRef(null);
  const lightButton = useRef(null);
  const framingSelect = useRef(null);
  const lightHint = useId();
  const canvasRef = useRef(null);
  const guideAreaRef = useRef(null);
  const guideRef = useRef(null);
  const captureCoordinatorRef = useRef(null);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [quality, setQuality] = useState(null);
  const failure = feedback?.failure;

  function dismissFailure() {
    setFeedback(null);
    setQuality(null);
    captureButton.current?.focus({ preventScroll: true });
  }

  function saveFailedPhoto() {
    downloadCameraPhoto(failure.photo, message => {
      setFeedback(current => current === feedback ? { ...current, message } : current);
    });
  }

  useEffect(() => {
    setFeedback(null); setQuality(null); setError(null);
    const stopGuide = sealOnly ? () => {} : observePageScanGuide(videoRef.current, guideAreaRef.current, guideRef.current);
    const coordinator = startCameraCaptureCoordinator({
      video: videoRef.current, canvas: canvasRef.current,
      lightButton: lightButton.current, framingSelect: framingSelect.current,
      progress, getPublicKey: () => publicKeyRef.current,
      returnPayload, autoCapture, sealOnly, diagnosticReport,
      onScan, onReadingPhoto, onReady: setCameraReady,
      onFeedback: (message, failure) => setFeedback(message ? { message, failure } : null),
      onQuality: value => { stopGuide.observeQuality?.(value); setQuality(value); },
      onCameraError: message => { setError(message); onCameraFailed(true); },
    });
    captureCoordinatorRef.current = coordinator;
    return () => {
      captureCoordinatorRef.current = null;
      coordinator.stop();
      stopGuide();
    };
  }, [onScan, returnPayload, onReadingPhoto, onCameraFailed, autoCapture, sealOnly, progress, diagnosticReport]);

  useEffect(() => {
    if (captureRequest > 0) captureCoordinatorRef.current?.capture();
  }, [captureRequest]);

  if (error && !progressSnapshot) {
    return React.createElement("div", { className: "ar-error" },
      React.createElement("h2", null, "Camera unavailable"),
      React.createElement("p", { role: "alert" }, error),
      React.createElement("button", { onClick: onClose, style: { marginTop: "1rem" }}, "Close")
    );
  }

  return React.createElement("div", { className: "ar-camera" },
    React.createElement("video", {
      ref: videoRef,
      playsInline: true,
      autoPlay: true,
    }),
    React.createElement(CameraCaptureNotice, { progress }),
    React.createElement("div", { className: "page-scan-guide-area", ref: guideAreaRef, hidden: sealOnly, "aria-hidden": "true" },
      React.createElement("div", { className: "page-scan-guide", ref: guideRef, hidden: true },
        React.createElement("span", null),
        React.createElement("span", null),
        React.createElement("span", null),
        React.createElement("span", null)
      )
    ),
    React.createElement("canvas", { ref: canvasRef, style: { display: "none" } }),
    !cameraReady && !failure && !progressSnapshot ? React.createElement(CameraLoadingIndicator, { message: feedback?.message || "Starting camera…" }) : null,
    React.createElement(PhotoScanProgress, { progress }),
    React.createElement("p", { id: lightHint, className: "ar-light-feedback camera-light-hint", role: "status",
      hidden: Boolean(progressSnapshot) }),
    (cameraReady || failure) && !progressSnapshot ? React.createElement("div", { className: "ar-scan-feedback ar-camera-advice", role: "status", "aria-live": "polite",
      "aria-label": !cameraReady ? feedback.message : undefined },
      quality && !feedback ? React.createElement("span", null, quality.message) : null,
      feedback ? React.createElement("span", null, feedback.message) : null,
      failure ? React.createElement("div", { className: "ar-failure-actions" },
        failure.photo ? React.createElement("button", { type: "button", onClick: saveFailedPhoto }, "Save scan photo") : null,
        React.createElement("button", { type: "button", onClick: dismissFailure }, "Dismiss")) : null,
      !quality && !feedback ? (sealOnly ? "Move closer until one large QR fills the view." : "Keep all four page corners visible. Avoid glare.") : null,
      quality?.state === "hold" && !feedback ? React.createElement("progress", { className: "capture-readiness", max: 1,
        value: quality.progress, "aria-label": "Steady hold before automatic capture" }) : null) : null,
    React.createElement("div", { className: "ar-camera-tools" },
      scanTarget ? React.createElement("select", { className: "ar-scan-target", "aria-label": "Scan target", value: scanTarget,
        disabled: Boolean(progressSnapshot), onChange: event => onScanTargetChange(event.target.value) },
        React.createElement("option", { value: "page" }, "Whole page"),
        React.createElement("option", { value: "seal" }, "Individual seal")) : null,
      React.createElement("select", { ref: framingSelect, className: "ar-framing", hidden: true,
        "aria-label": "Camera framing", "aria-describedby": lightHint }),
      React.createElement("button", { type: "button", className: "ar-light", ref: lightButton, hidden: true,
        "aria-describedby": lightHint }, "Flashlight off"),
      React.createElement("button", { className: "ar-close", onClick: onClose }, "Close"))
  );
}

function CameraLoadingIndicator({ message }) {
  return React.createElement("div", { "aria-label": message, className: "ar-camera-loading", role: "status", "aria-live": "polite" },
    React.createElement("span", { className: "ar-camera-spinner", "aria-hidden": "true" }),
    React.createElement("span", null, message)
  );
}

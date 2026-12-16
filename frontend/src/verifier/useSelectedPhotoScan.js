import { isHealthCardScan } from "../qr/qrPayload.js";
import { useEffect, useRef, useState } from "react";
import { preparePhotoScanner, scanPhotoInWorker } from "../qr/photoScanClient.js";
import { readCameraPhotoFile, cameraCaptureFeedback } from "../qr/cameraPhoto.js";
import { usePhotoScanProgress } from "../qr/PhotoScanProgress.jsx";

export function useSelectedPhotoScan({ session, sourceEpoch, publicKey, addSeal, onCredentials, setNotice }) {
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);
  const activeScan = useRef(null);
  const photoProgress = usePhotoScanProgress();

  useEffect(() => { preparePhotoScanner(); }, []);
  useEffect(() => {
    requestId.current += 1;
    photoProgress.clear();
    setBusy(false);
    return () => { requestId.current += 1; activeScan.current?.abort(); };
  }, [session, sourceEpoch, photoProgress]);

  async function open(file) {
    activeScan.current?.abort();
    const controller = new AbortController();
    activeScan.current = controller;
    const request = ++requestId.current;
    setAttempt(request);
    const progress = photoProgress.begin("opening");
    let canvas;
    setBusy(true);
    setNotice("");
    try {
      canvas = document.createElement("canvas");
      let captureDiagnostic = null;
      const pixels = await readCameraPhotoFile(file, canvas, {
        signal: controller.signal, requireHighResolution: false,
        onDiagnostic: diagnostic => { captureDiagnostic = diagnostic; },
      });
      if (request !== requestId.current) return;
      if (!pixels) throw new Error("This photo could not be opened at a usable size. Choose another photo.");
      progress.photoReady();
      const action = cameraCaptureFeedback(
        await scanPhotoInWorker(pixels, { returnPayload: true, allowCredentialBatch: Boolean(onCredentials), publicKey, signal: controller.signal, onStage: progress.stage }), captureDiagnostic);
      if (request !== requestId.current) return;
      if (action.status === "credentials") onCredentials(action.texts, file);
      else if (action.status === "found-multiple" && isHealthCardScan(action.texts)) addSeal(action.texts);
      else if (action.status === "found-multiple") action.texts.forEach((seal, index) => addSeal(seal, index === 0 ? canvas : null));
      else if (action.status === "found") addSeal(action.text, canvas);
      else setNotice(action.message || "No readable seal found. Try another photo.");
      if (action.timedOut && action.message) setNotice(action.message);
    } catch (error) {
      if (request === requestId.current && error.name !== "AbortError") setNotice(error.message);
    } finally {
      progress.stop();
      if (canvas) canvas.width = canvas.height = 0;
      if (request === requestId.current) { activeScan.current = null; setBusy(false); }
    }
  }

  function cancel() {
    requestId.current += 1;
    activeScan.current?.abort();
    activeScan.current = null;
    photoProgress.clear();
    setBusy(false);
    setNotice("Photo scan cancelled.");
  }

  return { open, cancel, busy, attempt, progress: photoProgress };
}

import { restricted, verificationOnly } from "../restricted/profile.js";
import { onModuleFailure, unavailableMessage } from "../restricted/failure.js";
import { startModule } from "../restricted/module.js";
import { qrFrameAction } from "./decodePhoto.js";
import { decodePhotoWithRecovery } from "./decodePhotoRecovery.js";
import { createQrFrameScanner } from "./scanQrImage.js";
import { createPageCaptureGate } from "./pageCaptureQuality.js";
import { preparePhotoReadingPixels } from "../verifier/photoReadingPixels.js";
import { scanStageDiagnostic } from "./photoScanDiagnostics.js";

// A camera session submits one frame at a time. Quality-approved captures
// finish all recovery on that photo; ordinary live scanning stays bounded.
let scanQrFrame;
const moduleFailed = () => self.postMessage({ moduleFailed: true, error: restricted ? "Restricted scanner unavailable." : unavailableMessage });
onModuleFailure(moduleFailed);
const captureGate = createPageCaptureGate();
self.onmessage = async ({ data: { restricted: requested = false, verificationOnly: publicOnly = false, image, returnPayload, publicKey, allowCredentialBatch, live = false, requirePageQuality = false, captureOnly = false, sealOnly = false, frameTime, prepareReading = false } }) => {
  try {
    if (requested !== restricted || publicOnly !== verificationOnly) return moduleFailed();
    if (restricted && !prepareReading) await startModule();
    if (prepareReading) {
      const action = preparePhotoReadingPixels(image);
      self.postMessage({ action }, [action.image.data.buffer]);
      return;
    }
    scanQrFrame ??= createQrFrameScanner({ preferWatermark: requirePageQuality, sealOnly });
    const quality = requirePageQuality ? captureGate.update(image, frameTime, { captureOnly }) : null;
    // Hand capture to the camera without decoding its lower-detail preview.
    // Keep this worker's gate so unchanged paper cannot trigger another shot.
    if (quality?.ready && captureOnly) {
      self.postMessage({ captured: true, captureOnly: true, quality });
      return;
    }
    if (quality?.ready) self.postMessage({ captured: true, quality });
    let action = quality && !quality.ready ? { status: "continue" } : quality?.ready || !live
      ? await decodePhotoWithRecovery(image, { returnPayload, publicKey, ...(allowCredentialBatch ? { allowCredentialBatch } : {}), ...(sealOnly ? { sealOnly } : {}),
        onProgress: action => self.postMessage({ progress: action }),
        onRejectedCandidate: action => self.postMessage({ rejectedCandidate: action }),
        onStage: value => {
          const scanStage = scanStageDiagnostic(value);
          if (scanStage) self.postMessage({ scanStage });
        } })
      : qrFrameAction(image, scanQrFrame(image.data, image.width, image.height), { returnPayload });
    if (quality?.ready && action.status === "continue") action = {
      status: "feedback", message: "The page seal could not be read. Frame the page again, or use Capture now.",
    };
    self.postMessage(quality ? { action, quality } : { action });
  }
  catch (error) { self.postMessage({ error: error.message || "The photo could not be scanned." }); }
};

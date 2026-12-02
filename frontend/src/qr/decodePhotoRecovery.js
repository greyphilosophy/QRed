import { createPhotoScan } from "./decodePhoto.js";
import { PHOTO_SCAN_BUDGET_MS, photoScanTimeoutAction } from "./photoScanBudget.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { computeKeyId } from "../sealSignature.js";
import trustedAuthorities from "../trustedAuthorities.json";

export const MAX_PHOTO_CANDIDATE_CHECKS = 8;
const MAX_REJECTED_PAYLOAD_CHARACTERS = 64 * 1024;

function singleOriginal(action) {
  const texts = action?.status === "found" ? [action.text]
    : action?.status === "found-multiple" ? action.texts : [];
  if (texts?.length !== 1) return null;
  const record = decodeSeal(texts[0]);
  return record && !record.multipart && !record.seal_sheet ? { text: texts[0], record } : null;
}

// Runs in the photo worker, retaining one transferred frame while signature
// checks yield. Rejection resumes the same optical stages and preparation;
// neither the total deadline nor the external client watchdog is restarted.
// This never chooses wording by similarity to an expected document.
export async function decodePhotoWithRecovery(image, { publicKey = "", onRejectedCandidate,
  maxDurationMs = PHOTO_SCAN_BUDGET_MS, onProgress, ...options } = {}) {
  const deadline = performance.now() + maxDurationMs;
  const scan = createPhotoScan(image, { ...options, maxDurationMs,
    onProgress: action => {
      // A complete single original is a candidate pending validation. It must
      // not pollute the multipart checkpoint if a subsequent check rejects it.
      if (!singleOriginal(action)) onProgress?.(action);
    } });
  let fallback = null, checked = 0, rejectedCharacters = 0, publicKeyId;
  try {
    let step = scan.next();
    while (true) {
      const action = step.value, candidate = singleOriginal(action);
      if (!candidate) return action?.status === "found-multiple" || (action?.status === "found" && decodeSeal(action.text))
        ? action : fallback || action;
      const { text, record } = candidate;
      // A missing authority or a different imported key cannot establish that
      // the optical reading is wrong. Keep the normal UNVERIFIED/INVALID UI
      // outcome; never manufacture a trusted key from the seal itself.
      if (record.version === "4") {
        if (!trustedAuthorities[record.key_id]) return action;
      } else {
        if (typeof publicKey !== "string" || !publicKey.trim()) return action;
        if (publicKeyId === undefined) {
          try { publicKeyId = await computeKeyId(publicKey); } catch { publicKeyId = null; }
        }
        if (publicKeyId !== record.key_id) return action;
      }
      if (performance.now() >= deadline) return photoScanTimeoutAction(fallback || action);
      const verified = await verifyQRedSeals([text], publicKey);
      checked++;
      if (verified.status !== "INVALID" && verified.status !== "ERROR") return action;
      // Preserve the first rejected reading if no better optical candidate is
      // recovered, so the verifier still shows the failure instead of hiding
      // it behind "no seal found". Keep alternatives out of the seal set.
      fallback ??= action;
      onRejectedCandidate?.(fallback);
      rejectedCharacters += text.length;
      if (step.done || checked >= MAX_PHOTO_CANDIDATE_CHECKS ||
          rejectedCharacters >= MAX_REJECTED_PAYLOAD_CHARACTERS) return fallback;
      if (performance.now() >= deadline) return photoScanTimeoutAction(fallback);
      step = scan.next(false);
    }
  } finally { scan.return(); }
}

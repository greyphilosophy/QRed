import { createPhotoScan } from "./decodePhoto.js";
import { PHOTO_SCAN_BUDGET_MS, photoScanTimeoutAction } from "./photoScanBudget.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { computeKeyId } from "../sealSignature.js";
import trustedAuthorities from "../trustedAuthorities.json";
import { createMultipartCandidateResolver, hasCompleteMultipartCandidate } from "./multipartCandidates.js";
import { actionTexts, mergePhotoScanActions, MAX_PHOTO_PAYLOAD_CHARACTERS } from "./photoScanActions.js";

export const MAX_PHOTO_CANDIDATE_CHECKS = 8;
const MAX_REJECTED_PAYLOAD_CHARACTERS = MAX_PHOTO_PAYLOAD_CHARACTERS;

function singleOriginal(action) {
  const texts = actionTexts(action);
  if (texts.length !== 1) return null;
  const record = decodeSeal(texts[0]);
  return record && !record.multipart && !record.seal_sheet ? { text: texts[0], record } : null;
}

function createAuthenticationCheck(publicKey) {
  let publicKeyId;
  return async record => {
    if (record.version === "4") return Boolean(trustedAuthorities[record.key_id]);
    if (typeof publicKey !== "string" || !publicKey.trim()) return false;
    if (publicKeyId === undefined) {
      try { publicKeyId = await computeKeyId(publicKey); } catch { publicKeyId = null; }
    }
    return publicKeyId === record.key_id;
  };
}

// Runs in the photo worker, retaining one transferred frame while signature
// checks yield. Rejection resumes the same optical stages and preparation;
// neither the total deadline nor the external client watchdog is restarted.
// This never chooses wording by similarity to an expected document.
export async function decodePhotoWithRecovery(image, { publicKey = "", onRejectedCandidate,
  maxDurationMs = PHOTO_SCAN_BUDGET_MS, onProgress, ...options } = {}) {
  const deadline = performance.now() + maxDurationMs;
  let fallback = null, multipartFallback = false, checked = 0, rejectedCharacters = 0;
  const canAuthenticate = createAuthenticationCheck(publicKey);
  const resolveMultipart = createMultipartCandidateResolver({ publicKey, canAuthenticate,
    shouldContinue: () => performance.now() < deadline });
  const scan = createPhotoScan(image, { ...options, maxDurationMs,
    onProgress: action => {
      // Complete originals await signature/integrity checks. Incomplete chunks
      // still checkpoint promptly, while a rejected complete variant cannot
      // replace the watchdog checkpoint with an unvalidated apparent success.
      if (!singleOriginal(action) && !hasCompleteMultipartCandidate(action)) onProgress?.(action);
    } });
  try {
    let step = scan.next();
    while (true) {
      let action = step.value;
      // A terminal partial reading must not hide a previously complete but
      // invalid multipart set, nor lose other legitimate records. It may also
      // provide exactly the missing alternative needed to resolve that set.
      if (multipartFallback && actionTexts(action).some(text => decodeSeal(text))) {
        action = mergePhotoScanActions(action, fallback);
      }
      const candidate = singleOriginal(action);
      if (!candidate) {
        if (!hasCompleteMultipartCandidate(action)) {
          if (fallback && !actionTexts(action).some(text => decodeSeal(text))) return fallback;
          return action?.status === "found-multiple" || (action?.status === "found" && decodeSeal(action.text))
            ? action : fallback || action;
        }
        if (performance.now() >= deadline) return photoScanTimeoutAction(fallback || action);
        const resolved = await resolveMultipart(action);
        if (!resolved.retry) return resolved.action;
        // Keep the whole unresolved collection, including other real records.
        // We cannot identify a bad individual chunk from a failed digest alone.
        // Later optical evidence is combined with retained alternatives under
        // a fixed verification budget, rather than discarding correct pieces.
        fallback = resolved.action;
        multipartFallback = true;
        onRejectedCandidate?.(fallback);
        if (step.done || resolved.bounded) return fallback;
        if (performance.now() >= deadline) return photoScanTimeoutAction(fallback);
        step = scan.next({ retryMultipart: true, texts: actionTexts(resolved.action),
          skipPayloads: resolved.skipPayloads });
        continue;
      }
      const { text, record } = candidate;
      // A missing authority or a different imported key cannot establish that
      // the optical reading is wrong. Keep the normal UNVERIFIED/INVALID UI
      // outcome; never manufacture a trusted key from the seal itself.
      if (!await canAuthenticate(record)) return action;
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

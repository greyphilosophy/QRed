// Shared by worker recovery and its UI watchdogs. These helpers retain optical
// evidence only; the normal verifier still decides integrity and authenticity.
export const MAX_PHOTO_PAYLOAD_CHARACTERS = 64 * 1024;

export function actionTexts(action) {
  return action?.status === "found" ? [action.text]
    : action?.status === "found-multiple" && Array.isArray(action.texts) ? action.texts : [];
}

export function mergePhotoScanActions(action, retained) {
  const combined = { ...action, status: "found-multiple",
    texts: [...new Set([...actionTexts(retained), ...actionTexts(action)])] };
  delete combined.text;
  return combined;
}

export function photoScanCheckpoint(partial, fallback) {
  // The recovery worker rejects a single original separately from genuine
  // multipart progress. A rejected multi-part collection, however, includes
  // recovered pieces withheld from progress while its digest was checked.
  // Keep those pieces and any later observations if the watchdog must stop it.
  if (fallback?.status !== "found-multiple" || actionTexts(fallback).length < 2) {
    return partial || fallback;
  }
  if (!actionTexts(partial).length) return fallback;
  const combined = mergePhotoScanActions(partial, fallback);
  const characters = combined.texts.reduce((length, text) => length + (text?.length || 0), 0);
  return characters <= MAX_PHOTO_PAYLOAD_CHARACTERS ? combined : fallback;
}

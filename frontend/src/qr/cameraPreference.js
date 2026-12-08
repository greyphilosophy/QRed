let selectedId = null;

try { globalThis.localStorage?.removeItem("qred.document-camera.v1"); }
catch { /* Camera access still works when browser storage is blocked. */ }

function validId(id) {
  return typeof id === "string" && id.trim().length > 0 && id.length <= 512;
}

export function preferredCameraId() {
  return selectedId;
}

export function rememberPreferredCamera(track) {
  let settings;
  try { settings = track?.getSettings?.(); } catch { return null; }
  if (settings?.facingMode === "user" || !validId(settings?.deviceId)) return null;
  selectedId = settings.deviceId;
  return selectedId;
}

export function forgetPreferredCamera(id) {
  if (preferredCameraId() !== id) return;
  selectedId = null;
}

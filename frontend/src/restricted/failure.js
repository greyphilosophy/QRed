export const unavailableMessage = "QRed seal verification unavailable. Reload QRed while online and try again.";
let failed = false;
export function moduleFailed() { return failed; }
const failure = new EventTarget();
export function onModuleFailure(stop) {
  if (failed) stop();
  else failure.addEventListener("stop", stop, { once: true });
  return () => failure.removeEventListener("stop", stop);
}

export function stopModule() {
  if (failed) return;
  failed = true;
  failure.dispatchEvent(new Event("stop"));
}

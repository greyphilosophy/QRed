let failed = false;
export function moduleFailed() { return failed; }
const failure = new EventTarget();
export function onModuleFailure(stop) {
  if (failed) stop();
  else failure.addEventListener("stop", stop, { once: true });
}

export function stopModule() {
  if (failed) return;
  failed = true;
  failure.dispatchEvent(new Event("stop"));
}

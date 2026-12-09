export function createSealingAttempt() {
  let current = null;
  let phase = "idle";
  const listeners = new Set();
  const isCurrent = request => request !== null && current === request;
  const isActive = (request, expectedPhase) => isCurrent(request) && !request.controller.signal.aborted &&
    (expectedPhase === undefined || phase === expectedPhase);

  function publish(nextPhase) {
    if (phase === nextPhase) return;
    phase = nextPhase;
    listeners.forEach(listener => listener());
  }

  return {
    get current() { return current; },
    getSnapshot: () => phase,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    isCurrent,
    isActive,
    reserve(details = {}) {
      if (current) return null;
      current = { ...details, controller: new AbortController() };
      return current;
    },
    transition(request, nextPhase) {
      if (!isActive(request)) return false;
      publish(nextPhase);
      return true;
    },
    cancel() {
      const request = current;
      if (!isActive(request)) return false;
      request.controller.abort();
      if (isCurrent(request)) publish("cancelling");
      return true;
    },
    settle(request) {
      if (!isCurrent(request)) return false;
      current = null;
      publish("idle");
      return true;
    },
    dispose() {
      const request = current;
      current = null;
      phase = "idle";
      listeners.clear();
      request?.controller.abort();
    },
  };
}

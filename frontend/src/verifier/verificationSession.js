import { matchingKey, lookupTarget } from "../external/nativeKey.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection, sealCollectionProgress } from "../sealCollection.js";

// Exact-file proof replaces photograph acquisition, not the collection summary
// or its warnings. Keep the original progress data for ordinary page checks.
export function collectionProgressMessage(progress, proof) {
  const message = progress?.message || "";
  return proof?.status === "matched"
    ? message.replace(/ Now photograph the (?:original page|\d+ original pages)\./, "")
    : message;
}

// Both verifier screens use this collection and async lifetime. UI state,
// camera frames and key lookup policy remain with their callers.
export function createVerificationSession() {
  let revision = 0, externalKey = null;
  let snapshot = { publicKey: "", keyOrigin: "selected", seals: [], results: [], busy: false, session: 0, progress: null };
  const listeners = new Set();

  function publish(changes) {
    snapshot = { ...snapshot, ...changes };
    snapshot.progress = sealCollectionProgress(snapshot.seals, snapshot.results);
    listeners.forEach(listener => listener());
  }

  return {
    getSnapshot: () => snapshot,
    getExternalKey: () => externalKey,
    getPublicKey: () => snapshot.publicKey,
    selectKey(value, { source = "selected", pdfFileCheck, checks, verifyPage } = {}) {
      const publicKey = typeof value === "function" ? value(snapshot.publicKey) : value;
      if (publicKey === snapshot.publicKey && source === snapshot.keyOrigin && !externalKey) return;
      externalKey = null;
      revision += 1;
      publish({ publicKey, keyOrigin: source, results: [] });
      if (pdfFileCheck?.hasSource()) return pdfFileCheck.reverify();
      checks?.clear();
      return this.verify(publicKey, verifyPage);
    },
    collect(seal, frame, photos, verifyPage, options) {
      const captured = photos.capture(seal, frame, options);
      if (!this.add(seal)) return captured;
      return Promise.all([captured, this.verify(snapshot.publicKey, verifyPage)]);
    },
    acceptPdf({ seals, results, images }, photos) {
      photos.adopt(images);
      photos.bindResults(results);
      this.acceptVerified(seals, results);
    },
    async useExternalKey(results, keys, plan, signal, pdfFileCheck) {
      const target = lookupTarget(results, { recheck: true });
      const request = revision;
      if (!target || snapshot.results !== results || signal.aborted) return false;
      const candidate = await matchingKey(target, keys, plan);
      if (!candidate || signal.aborted || request !== revision || snapshot.results !== results) return false;
      externalKey = candidate;
      if (pdfFileCheck.hasSource()) await pdfFileCheck.reverify();
      else await this.verify("");
      return true;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    add(seals) {
      const next = [...new Set([...snapshot.seals, ...[seals].flat().filter(seal => decodeSeal(seal))])];
      if (next.length === snapshot.seals.length) return false;
      revision += 1;
      publish({ seals: next, results: [], busy: true });
      return true;
    },
    async verify(publicKey, verify = verifyQRedSeals) {
      const request = ++revision;
      const seals = snapshot.seals;
      publish({ busy: seals.length > 0, results: [] });
      const ordered = await verifySealCollection(seals, publicKey, verify, externalKey);
      if (request !== revision) return;
      publish({ results: ordered, busy: false });
      return ordered;
    },
    cancel() { revision += 1; },
    reset({ retainKey = false } = {}) {
      if (!retainKey) externalKey = null;
      revision += 1;
      publish({ seals: [], results: [], busy: false });
    },
    // Only the upload controller calls this after production signature checks.
    // Replacing a complete upload is atomic; observers never see page images
    // paired with records left over from a different PDF.
    acceptVerified(seals, results) {
      revision += 1;
      publish({ seals: [...seals], results: [...results], busy: false });
    },
    clear() {
      externalKey = null;
      revision += 1;
      publish({ seals: [], results: [], busy: false, session: snapshot.session + 1 });
    },
  };
}

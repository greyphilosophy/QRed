import { comparePdfLayer } from "./pdfLayer.js";
import { orientPhoto, photoBlob } from "./photoOrientation.js";
import { createPhotoOcrReader, openPagePhoto } from "./photoOcr.js";
import { comparePageReading } from "./photoReading.js";
import { renderPdfPagePhoto } from "./pdfPagePhoto.js";
import { prepareOfflineChecking } from "./prepareOfflineChecking.js";

// One OCR worker, one page at a time. All document data belongs to this session;
// explicit offline preparation loads and caches only public application assets.
export function createPageTextChecks({ reader = createPhotoOcrReader(), open = openPagePhoto, renderPdf = renderPdfPagePhoto,
  prepareOfflineResources = prepareOfflineChecking,
  createUrl = file => URL.createObjectURL(file), revokeUrl = url => URL.revokeObjectURL(url) } = {}) {
  const listeners = new Set(), records = new Map();
  let ready = false, error = "", job = null, paused = false, disposed = false;
  let offlineReady = false, offlinePreparation = null, offlineError = "";
  let snapshot = { pages: [], ready, preparing: false, error, offlineReady, offlinePreparing: false, offlineError };
  function publish() {
    snapshot = { pages: [...records.values()], ready, preparing: job?.kind === "prepare", error,
      offlineReady, offlinePreparing: !!offlinePreparation, offlineError };
    listeners.forEach(listener => listener());
  }
  function release(record) {
    if (record.url) revokeUrl(record.url);
    record.url = null; record.comparison = null; record.file = null; record.pdfFile = null; record.page = null; record.reference = "";
  }
  function cancelJob() {
    if (job?.canvas) job.canvas.width = job.canvas.height = 0;
    job?.abort?.abort();
    offlinePreparation?.abort.abort();
    job = null; ready = false; offlineReady = false; offlinePreparation = null; offlineError = ""; reader.dispose();
  }
  async function prepare() {
    if (disposed) throw new Error("This check has ended.");
    if (ready) return;
    if (job?.kind === "prepare") return job.promise;
    const current = { kind: "prepare" };
    job = current; error = "";
    current.promise = Promise.resolve().then(() => reader.prepare()).then(() => {
      if (job !== current || disposed) throw new Error("This check has ended.");
      ready = true;
    }).catch(cause => {
      if (job !== current || disposed) throw cause;
      // OCR workers can reject with a string. Give both the review and its
      // camera entry the same readable error, even while the review is hidden.
      const detail = cause?.message || (typeof cause === "string" ? cause : "");
      error = "Text recognition could not load." + (detail ? ` ${detail}` : "");
      throw new Error(error, { cause });
    }).finally(() => {
      if (job === current) { job = null; publish(); pump(); }
    });
    publish();
    return current.promise;
  }
  async function prepareOffline() {
    if (disposed) throw new Error("This check has ended.");
    if (offlineReady && ready) return;
    if (offlinePreparation) return offlinePreparation.promise;
    const current = { abort: new AbortController() };
    offlinePreparation = current; offlineError = "";
    current.promise = Promise.all([prepare(), Promise.resolve().then(() => prepareOfflineResources({ signal: current.abort.signal }))]).then(() => {
      if (offlinePreparation !== current || disposed) throw new Error("This check has ended.");
      offlineReady = true;
    }).catch(cause => {
      if (offlinePreparation !== current || disposed) throw cause;
      offlineError = "Offline checking could not be prepared." + (cause?.message ? ` ${cause.message}` : "");
      throw new Error(offlineError, { cause });
    }).finally(() => {
      current.abort.abort();
      if (offlinePreparation === current) { offlinePreparation = null; publish(); }
    });
    publish();
    return current.promise;
  }
  function pump() {
    if (disposed || paused || job || error) return;
    const record = [...records.values()].find(item => item.state === "queued");
    if (!record) return;
    if (!ready) { prepare().catch(() => {}); return; }
    const current = { kind: "read", record, abort: new AbortController() };
    job = current; record.state = "reading"; record.progress = null; publish();
    const valid = () => job === current && records.get(record.id) === record && !disposed;
    (async () => {
      let canvas;
      try {
        const file = record.pdfFile ? await renderPdf(record.pdfFile, record.pdfPageNumber, current.abort.signal) : record.file;
        if (!valid()) return;
        canvas = await open(file);
        if (!valid()) return;
        current.canvas = canvas;
        let preview = file;
        if (!record.pdfPage && !record.pdfFile) {
          const oriented = await orientPhoto(canvas, reader, current.abort.signal, record.turns);
          canvas = oriented.canvas;
          if (!valid()) return;
          current.canvas = canvas;
          record.turns = oriented.turns;
          if (record.turns) preview = await photoBlob(canvas);
          if (!valid()) return;
        }
        record.width = canvas.width; record.height = canvas.height;
        // PDF previews are rendered lazily by the selected page view. Keeping
        // one PNG URL per completed PDF page would defeat the bounded queue.
        if (!record.pdfFile) record.url = createUrl(preview);
        publish();
        const words = await reader.read(canvas, event => {
          if (!valid()) return;
          const progress = event.status === "recognizing text" && Number.isFinite(event.progress)
            && event.progress >= 0 && event.progress < 1 ? event.progress : null;
          if (record.progress === progress) return;
          record.progress = progress; publish();
        }, { text: record.page.content, evidence: record.page.evidence, file, pageNumber: record.page.page_number,
          ...(record.turns ? { turns: record.turns } : {}),
          ...(record.pdfPage ? { pdfPage: true } : {}) });
        if (!valid()) return;
        record.comparison = comparePageReading(record.page.content, words, canvas, record.page.evidence, { pageNumber: record.page.page_number });
        const layer = comparePdfLayer(file, { width: canvas.width, height: canvas.height, words: words.words ?? words });
        if (layer) {
          record.comparison.pdfLayer = layer;
          if (layer.items.length && record.comparison.status === "matches") record.comparison.status = "uncertain";
        }
        record.state = record.comparison.status;
        record.progress = null;
      } catch (cause) {
        if (valid()) { record.state = "error"; record.error = `Could not read this page. ${cause.message}`; }
      } finally {
        if (canvas) canvas.width = canvas.height = 0;
        if (valid()) { job = null; publish(); pump(); }
      }
    })();
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    prepare,
    prepareOffline,
    update(results, photos, { scanning = false, verifying = false } = {}) {
      if (disposed) return;
      paused = scanning || verifying;
      // Verification temporarily removes results while reconstructing seals.
      // Do not discard a completed comparison until the new verdict is known.
      if (verifying) return;
      const keep = new Set();
      for (const page of results) {
        if (page.status !== "VALID" || page.signature_valid !== true || !page.content?.trim()) continue;
        const id = page.document_id;
        keep.add(id);
        const capture = photos.filter(photo => photo.documentId === id || page.photo_ids?.includes(photo.documentId))
          .reduce((latest, photo) => !latest || photo.id > latest.id ? photo : latest, null);
        const reference = `${page.key_id}:${page.page_hash}:${page.content}`;
        const old = records.get(id);
        if (old && old.reference === reference && old.captureId === capture?.id) continue;
        if (job?.record === old && old) cancelJob();
        if (old) release(old);
        records.set(id, { id, page, reference, captureId: capture?.id, file: capture?.file,
          pdfFile: capture?.pdfFile, pdfPageNumber: capture?.pdfPageNumber,
          pdfPage: capture?.pdfPage === true,
          state: capture ? "queued" : "missing", comparison: null, url: null });
      }
      for (const [id, record] of records) if (!keep.has(id)) {
        if (job?.record === record) cancelJob();
        release(record); records.delete(id);
      }
      publish(); pump();
    },
    rotate(id) {
      const record = records.get(id);
      if (!record?.file || record.pdfPage || record.pdfFile || job?.record === record) return;
      record.turns = ((record.turns ?? 0) + 1) % 4;
      this.retry(id);
    },
    retry(id) {
      const record = records.get(id);
      if ((record?.file || record?.pdfFile) && job?.record !== record) {
        if (record.url) revokeUrl(record.url);
        record.url = null; record.comparison = null; record.error = ""; record.state = "queued";
      }
      error = ""; publish(); pump();
    },
    clear() {
      cancelJob();
      records.forEach(release); records.clear(); error = ""; publish();
    },
    dispose() { this.clear(); disposed = true; listeners.clear(); },
  };
}

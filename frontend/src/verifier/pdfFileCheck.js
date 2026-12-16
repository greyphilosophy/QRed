import { groupCredentials } from "./credentialBatch.js";
import { nativeVerificationKey } from "../external/nativeKey.js";
import { isHealthCardScan } from "../qr/qrPayload.js";
import { inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "../pdf/finalPdfReceipt.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { pdfScanSummary, pdfTextWarning, scanPdfSeals } from "./scanPdf.js";
import { withPdfPageCanvas } from "./pdfPagePhoto.js";

const MAX_PDF_CODES = 256;
const idle = () => ({ busy: false, status: "", receiptStatus: null, proof: null, uploadId: null });

// Owns one immutable PDF upload. QR discovery is required to authenticate the
// ordered page records; none of its captures reach the OCR queue before the
// file proof has settled. The callers own their ordinary photo collection.
export function createPdfFileCheck({ getPublicKey = () => "", getExternalKey = () => null, verifyPage = verifyQRedSeals,
  onBegin = () => {}, onReverify = () => {}, onCancel = () => {}, onComplete = () => {}, onCredential, onCredentials, scan = scanPdfSeals,
  inspect = inspectFinalPdfReceipt, verifyReceipt = verifyFinalPdfReceipt } = {}) {
  const listeners = new Set();
  let state = idle(), source = null, generation = 0, disposed = false;
  const publish = changes => {
    state = { ...state, ...changes };
    listeners.forEach(listener => listener());
  };
  const current = item => !disposed && source === item && !item.abort.signal.aborted;
  function release() {
    if (!source) return;
    source.abort.abort(); source.check?.abort(); source.captures.clear();
    source = null;
  }
  async function verifyScanned(item, { recheck = false, verify = verifyPage } = {}) {
    if (!current(item) || !item.scanned) return;
    item.check?.abort();
    const checking = new AbortController();
    item.check = checking;
    const valid = () => current(item) && item.check === checking && !checking.signal.aborted;
    publish({ busy: true, proof: null, receiptStatus: "pending", status: "Checking PDF signatures on this device…" });
    try {
      if (recheck) onReverify();
      const seals = [...item.seals];
      const externalKey = getExternalKey();
      const results = await verifySealCollection(seals, getPublicKey(), verify, externalKey);
      if (!valid()) return;
      // The standalone verifier may resolve its external default key while
      // verifying records. The receipt still has to use that same trusted key.
      const key = results[0]?.[nativeVerificationKey];
      const savedKey = key?.remembered && results.every(page => page[nativeVerificationKey]?.publicKey === key.publicKey)
        ? key.publicKey : null;
      const verified = await verifyReceipt(item.candidate, { publicKey: externalKey?.publicKey || savedKey || getPublicKey(), verifiedPages: results,
        signal: checking.signal });
      if (!valid()) return;
      const matched = verified.status === "matched";
      const { hiddenTextPages, uncheckedTextPages } = item.summary;
      const proof = matched && (hiddenTextPages || uncheckedTextPages)
        ? { ...verified, hiddenTextPages, uncheckedTextPages } : verified;
      // onComplete publishes an already-verified record set atomically. The
      // matched branch never publishes an image to text recognition.
      onComplete({ uploadId: item.id, seals, results, proof,
        images: { photos: matched ? [] : [...item.captures.values()], notice: "" } });
      if (!valid()) return;
      publish({ busy: false, receiptStatus: proof.status, proof: matched ? proof : null,
        status: matched ? "" : pdfScanSummary(item.summary) });
    } catch (error) {
      if (valid()) publish({ busy: false, proof: null, receiptStatus: "error",
        status: `Could not check PDF signatures: ${error.message}` });
    }
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    hasSource: () => source !== null,
    async openFile(file) {
      if (!file || disposed) return;
      release();
      const item = { id: ++generation, abort: new AbortController(), check: null,
        seals: new Set(), scanned: false, captures: new Map(), captureSequence: 0 };
      source = item;
      // These calls precede the first await and every scan callback. In
      // particular, a replacement PDF with no QR codes clears the old result.
      publish({ ...idle(), uploadId: item.id, busy: true, receiptStatus: "pending", status: "Opening PDF on this device…" });
      onBegin({ uploadId: item.id, file });
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!current(item)) return;
        item.candidate = inspect(bytes, { signal: item.abort.signal });
        async function keep(seal, image, options = {}) {
          item.abort.signal.throwIfAborted();
          if (!current(item)) return;
          item.seals.add(seal);
          const decoded = decodeSeal(seal);
          if (decoded && image && (!decoded.seal_sheet || options.originalPage)) {
            if (!Number.isSafeInteger(options.pdfPageNumber) || options.pdfPageNumber < 1) {
              throw new Error("The PDF page image has no physical page association.");
            }
            const key = options.originalPage && options.documentId ? options.documentId : decoded.document_id;
            // Retain the immutable upload and physical page association, not
            // the full raster. Fallback OCR and previews render pages lazily,
            // so long PDFs cannot lose early pages to the photo buffer limit.
            item.captures.set(key, { id: ++item.captureSequence, key, documentId: key,
              chunkNumber: decoded.chunk_number, pdfPage: true, pdfFile: item.candidate.fallbackFile,
              pdfPageNumber: options.pdfPageNumber, uploadId: item.id });
          }
          item.abort.signal.throwIfAborted();
        }
        const byPage = new Map();
        let count = 0;
        let credentialImage;
        item.summary = await scan(item.candidate.fallbackFile, {
          signal: item.abort.signal,
          onProgress: ({ pageNumber, pageCount }) => {
            if (current(item)) publish({ status: `Reading seals on PDF page ${pageNumber} of ${pageCount}…` });
          },
          onSeal: keep,
          onCredential: (onCredentials || onCredential) && !item.candidate.receiptPresent ? (text, image, number = 1) => {
            if (count > MAX_PDF_CODES) return;
            if (!byPage.has(number)) byPage.set(number, new Set());
            const codes = byPage.get(number);
            if (!codes.has(text)) count++;
            codes.add(text);
            if (!onCredentials) credentialImage ??= image;
          } : undefined,
          onOriginalPage: (seal, image, options) => keep(seal, image, { ...options, originalPage: true }),
        });
        if (!current(item)) return;
        const { pageCount, failedPages } = item.summary;
        const eligible = count && !item.seals.size && !failedPages.length;
        const credentials = byPage.get(1);
        if (eligible && onCredentials) {
          const entries = groupCredentials(byPage);
          const file = item.candidate.fallbackFile;
          const single = onCredential && pageCount === 1 && count === 1;
          release();
          if (count > MAX_PDF_CODES || !entries && !single) {
            publish({ ...idle(), status: "Cannot separate these codes safely. Choose a smaller PDF or scan one code at a time." });
            return;
          }
          publish({ ...idle(), status: pdfTextWarning(item.summary).trim() });
          if (onCredential && pageCount === 1 && (!entries || entries.length === 1 && isHealthCardScan(entries[0].text))) {
            return onCredential(count === 1 ? credentials.values().next().value : [...credentials], null);
          }
          return onCredentials({ entries, file, pageCount, id: item.id,
            hiddenTextPages: item.summary.hiddenTextPages, uncheckedTextPages: item.summary.uncheckedTextPages });
        }
        if (eligible && credentials && pageCount === 1) {
          const credential = credentials.size === 1 ? credentials.values().next().value : [...credentials];
          if (isHealthCardScan(credential)) {
            release();
            publish(idle());
            return onCredential(credential, null);
          }
          if (credentials.size > 1) {
            release();
            publish({ ...idle(), status: "Multiple credentials found. Scan one barcode at a time." });
            return;
          }
          await withPdfPageCanvas(credentialImage, frame => {
            release();
            publish(idle());
            return onCredential(credential, frame);
          });
          return;
        }
        item.scanned = true;
        await verifyScanned(item);
      } catch (error) {
        if (!current(item)) return;
        release();
        publish({ ...idle(), receiptStatus: "error", status: `Could not read PDF seals: ${error.message}` });
      }
    },
    reverify({ verify } = {}) {
      if (source?.scanned) return verifyScanned(source, { recheck: true, verify });
    },
    cancel() {
      if (!source) return;
      release();
      publish({ ...idle(), status: "PDF checking stopped. No results from this upload were retained." });
      onCancel();
    },
    clear() {
      if (!source && !state.status) return false;
      release();
      publish(idle());
      return true;
    },
    dispose() { this.clear(); disposed = true; listeners.clear(); },
  };
}

export function pdfReceiptNotice(status) {
  if (status === "unavailable") return "QRed could not check this PDF’s signatures. Reload QRed while online and try again.";
  if (status === "absent") return "This PDF has no exact-file proof. Its seals and printed page are checked below.";
  if (status === "unsupported") return "Exact-file verification is not supported for this PDF. Its seals and printed page are checked below.";
  if (status === "untrusted") return "The selected trusted key does not authenticate this PDF’s exact-file proof. Open the issuer’s public key to check it.";
  if (status === "invalid") return "The exact-file proof did not verify. This PDF cannot be confirmed as unchanged; review the page checks below.";
  return "";
}

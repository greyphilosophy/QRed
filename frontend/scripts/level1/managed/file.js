import { createPdfFileCheck } from "../../../src/verifier/pdfFileCheck.js";
import { scanPdfSeals } from "../../../src/verifier/scanPdf.js";
import { decodeSeal, verifyQRedSeals } from "../../../src/qredVerifier.js";
import { documentRootFromHashes } from "../../../src/documentRoot.js";
import { inspectFinalPdfReceipt } from "../../../src/pdf/finalPdfReceipt.js";
import { encodeBase64Url } from "../../../src/byteCodec.js";

async function checkPdf(bytes, key, progress) {
  const candidate = inspectFinalPdfReceipt(bytes);
  if (candidate.status !== "candidate" || candidate.mode !== 3 ||
      candidate.originalPages > 64 || candidate.finalPages > 64) return null;
  let checked;
  const controller = createPdfFileCheck({
    getPublicKey: () => encodeBase64Url(key),
    inspect: () => candidate,
    scan: async (file, options) => {
      const summary = await scanPdfSeals(file, { ...options, maxBundlePages: 64, onOriginalPage: undefined,
        onProgress: ({ pageNumber, pageCount }) => progress(pageNumber, pageCount) });
      if (summary.failedPages.length || summary.pageCount !== candidate.finalPages) throw new Error("Incomplete scan");
      return summary;
    },
    verifyPage: async (seals, publicKey) => {
      if (!seals.every(value => ["3", "5"].includes(decodeSeal(value)?.version))) throw new Error("Unsupported seal");
      return verifyQRedSeals(seals, publicKey, {}, { maxBundlePages: 64 });
    },
    onComplete: ({ proof, results }) => { checked = { proof, results }; },
  });
  try {
    await controller.openFile(candidate.fallbackFile);
    if (checked?.proof?.status !== "matched" || checked.proof.mode !== 3) return null;
    const pages = checked.results;
    if (pages.length !== candidate.originalPages || pages.some(page => page.version !== "3" ||
        page.status !== "VALID" || !/^[0-9a-f]{64}$/.test(page.page_hash))) return null;
    if (await documentRootFromHashes(pages.map(page => page.page_hash)) !== pages[0].document_root) return null;
    return { records: pages.length, pages: checked.proof.finalPages };
  } finally {
    controller.dispose();
  }
}

document.currentScript.checkPdf = checkPdf;

import { withWalletSigner } from "./ethereumWallet.js";
import { documentMerkleRoot } from "./documentRoot.js";
import { requireAccountSigning } from "./signingPolicy.js";
import { createSignedRecord, DEFAULT_BOOTSTRAP_URL } from "./qredSealer.js";
import { PageLayoutError } from "./pdf/pageLayoutError.js";
import { resolveLayouts, snapshotLayouts } from "./pdf/pageLayouts.js";
import { withPageSealTransport } from "./sealRepacking.js";
import { DEFAULT_PAGE_LAYOUT, LEGAL_FOOTER_HEIGHT, LEGAL_PAGE_HEIGHT } from "./pdf/pageScaling.js";
import { QR_SIZE, planQrStampLayout, planQrStampLayoutForFooterBand } from "./pdf/qrLayout.js";
import { prepareEvidence } from "./pdf/prepareEvidence.js";
import { flattenPdfForSealing } from "./pdf/flattenPdf.js";
import { loadPdfTools } from "./pdf/loadPdfTools.js";
import { recordBudget, SignatureBudgetExceeded } from "./sealBudget.js";
import { canPackSignatureHints } from "./signatureHintCodec.js";
import { sealingCheckpoint } from "./pdf/sealingProgress.js";
import { attachFinalPdfReceipt } from "./pdf/finalPdfReceipt.js";
import { signingKeyAlgorithm, withLocalSigner } from "./signingKeys.js";
import { localSealVersion } from "./signatureProfile.js";
import { checkCreatedPage } from "./qredVerifier.js";

export async function qrPngBytes(value) {
  const tools = await loadPdfTools();
  return tools.qrPngBytes(value);
}

export { QR_SIZE, LEGAL_PAGE_HEIGHT, LEGAL_FOOTER_HEIGHT };
export { planQrStampLayout, planQrStampLayoutForFooterBand };

async function extractPdfPageTexts(file) {
  const { extractPdfPageTexts: readPages } = await loadPdfTools();
  return readPages(file);
}

export async function extractPdfText(file) {
  return extractPdfPageTexts(file).then((pages) => pages.join("\n\n").trim());
}

async function preparePageSealing(options) {
  const { privateKey, publicKey, issuerDid, bootstrapUrl, encodingStrategy, attested, pageScalingStrategy, pageLayouts, signal, onProgress } = options;
  const version = options.wallet ? "B" : attested ? "4" : localSealVersion(signingKeyAlgorithm(privateKey));
  const { file, pageSizes } = options.prepared;
  const { compactSignature = true } = options;
  const plannedHeader = compactSignature && canPackSignatureHints(version)
    ? recordBudget({ version, issuerDid, multiple: pageSizes.length > 1 }).minimumHeader : undefined;
  const layouts = resolveLayouts(pageSizes.length, pageScalingStrategy, pageLayouts);
  const plans = await prepareEvidence({ file, pageSizes, source: options.source, preparationCache: options.preparationCache,
    version, issuerDid, compactSignature, encodingStrategy, layouts, pageLayouts, signal, onProgress });
  if (plans.length !== layouts.length) throw new Error("Inconsistent PDF page count.");
  signal?.throwIfAborted();
  const timestamp = new Date().toISOString();
  const walletDocument = options.wallet && await options.wallet.signDocument(plans, timestamp);
  const merkleRoot = walletDocument?.root ?? await documentMerkleRoot(plans.map(page => page.body));
  const contexts = plans.map((_, index) => ({
    pageNumber: index + 1, pageCount: plans.length, documentRoot: merkleRoot,
    ...(walletDocument && { proof: walletDocument.proof(index), signature: walletDocument.signature }),
  }));
  const pages = plans.map((page, index) => ({
    content: page.body.slice(),
    metadata: { pdf: true, ...(page.pageEvidence ? { page_evidence: true } : {}),
      page_number: index + 1, page_count: plans.length,
      document_root: plans.length > 1 ? merkleRoot : null },
  }));
  return {
    pages,
    async complete({ attestations, progress, signer }) {
      await sealingCheckpoint(progress, "signing");
      if (attested && (!Array.isArray(attestations) || attestations.length !== plans.length)) {
        throw new Error("Missing page attestations");
      }
      const signed = await Promise.allSettled(plans.map((page, index) => createSignedRecord({
        content: page.text, pageEvidence: page.pageEvidence, publicKey, issuerDid,
        bootstrapUrl, encodingStrategy, timestamp, pageContext: contexts[index], compactSignature, plannedHeader,
        // Only watermark-eligible text pages need the one-or-four split.
        preferFourQrPage: page.hasPdfText && layouts[index].watermark,
        maxPageSeals: layouts[index].maxPageSeals,
        attestation: attestations?.[index],
      }, signer)));
      progress.signal?.throwIfAborted();
      const failures = signed.filter(item => item.status === "rejected");
      const needsFullBudget = item => plannedHeader !== undefined && item.reason instanceof SignatureBudgetExceeded;
      const fatal = failures.find(item => !(item.reason instanceof PageLayoutError) && !needsFullBudget(item));
      if (fatal) throw fatal.reason;
      if (failures.some(needsFullBudget)) {
        // A different thumbnail changes the document root shared by all pages.
        const full = await preparePageSealing({ ...options, compactSignature: false });
        return full.complete({ signer, progress });
      }
      if (failures.length) throw new PageLayoutError(failures.flatMap(item => item.reason.pageProblems));
      const results = signed.map(item => item.value);
      const signingPublicKey = attested ? attestations[0].public_key : signer.publicKey;
      const authorities = attested ? { [results[0].key_id]: signingPublicKey } : undefined;
      const verifiedPages = await Promise.all(results.map(result => checkCreatedPage(result.seals, signingPublicKey, authorities)));
      progress.signal?.throwIfAborted();
      return { results, plans, signingPublicKey, verifiedPages };
    },
  };
}

async function finishPdfSeal({ file, prepared, pageSealResults, plans, pageScalingStrategy, pageLayouts,
  signer, signingPublicKey, verifiedPages, signFinalPdf, signal, onProgress }) {
  // For seal sheets, sign the validated snapshot of form appearances but keep
  // the original pages and their live fields in the delivered document.
  const originalPages = resolveLayouts(plans.length, pageScalingStrategy, pageLayouts).every(layout => !layout.footer);
  const { renderSealedPdf } = await loadPdfTools();
  const placement = await renderSealedPdf({
    file: originalPages ? file : prepared.file, pageSealResults, pagesWithText: plans.map(page => page.hasPdfText), pageScalingStrategy, pageLayouts, signal, onProgress,
  });
  await sealingCheckpoint({ signal, onProgress }, "saving");
  const blob = await attachFinalPdfReceipt(new Uint8Array(await placement.blob.arrayBuffer()), {
    signer, publicKey: signingPublicKey, verifiedPages, signFinalPdf, signal,
  });
  const pageSealStrings = placement.pageSealStrings ?? pageSealResults.map(result => result.seals);
  const printedResults = pageSealResults.map((result, index) => withPageSealTransport(result, pageSealStrings[index]));
  const firstResult = printedResults[0] ?? null;
  return {
    ...placement, blob, ocrUnavailablePages: plans.filter(page => page.ocrUnavailable).map(page => page.pageNumber),
    sealResult: firstResult, stampedQrValues: placement.sheetSeals?.length ? placement.sheetSeals : firstResult?.seals ?? [],
    pageSealResults: printedResults, pageSealStrings, flattenedFieldCount: originalPages ? 0 : prepared.flattenedFieldCount,
  };
}

// Precompute all sensitive PDF work before the user initiates a provider login.
// No PDF, page text or keys are persisted or passed to any provider; these
// values live only in this browsing context's memory.
export async function prepareAccountPdfSeal({ file, bootstrapUrl = DEFAULT_BOOTSTRAP_URL,
  encodingStrategy = "automatic", pageScalingStrategy = DEFAULT_PAGE_LAYOUT, pageLayouts: choices, preparationCache, signal, onProgress }) {
  requireAccountSigning();
  const pageLayouts = snapshotLayouts(choices);
  await sealingCheckpoint({ signal, onProgress }, "preparing");
  const prepared = await flattenPdfForSealing(file);
  const plan = await preparePageSealing({
    prepared, source: file, bootstrapUrl, encodingStrategy, attested: true, pageScalingStrategy, pageLayouts, preparationCache, signal, onProgress,
  });
  return {
    pages: plan.pages,
    // Sign-in has its own active request. Its cancellation and progress
    // replace those used while preparing the PDF before the provider opens.
    async finish(attestations, { signal: finishSignal = signal, onProgress: finishProgress = onProgress, signFinalPdf } = {}) {
      if (typeof signFinalPdf !== "function") throw new Error("Account sealing requires final PDF attestation");
      const progress = { signal: finishSignal, onProgress: finishProgress };
      const { results, plans, signingPublicKey, verifiedPages } = await plan.complete({ attestations, progress });
      return finishPdfSeal({
        file, prepared, pageSealResults: results, plans, pageScalingStrategy, pageLayouts,
        signingPublicKey, verifiedPages, signFinalPdf, ...progress,
      });
    },
  };
}

export async function sealPdfInBrowser({ file, privateKey, publicKey, issuerDid, wallet, attestPages, signFinalPdf, bootstrapUrl = DEFAULT_BOOTSTRAP_URL, encodingStrategy = "automatic", pageScalingStrategy = DEFAULT_PAGE_LAYOUT, pageLayouts: choices, preparationCache, signal, onProgress }) {
  const pageLayouts = snapshotLayouts(choices);
  if (wallet && (attestPages || privateKey || publicKey || issuerDid || signFinalPdf)) throw new Error("Choose only one PDF signing method.");
  if (attestPages) requireAccountSigning();
  if (attestPages && typeof signFinalPdf !== "function") throw new Error("Account sealing requires final PDF attestation");
  await sealingCheckpoint({ signal, onProgress }, "preparing");
  const prepared = await flattenPdfForSealing(file);
  const progress = { signal, onProgress };
  const prepare = walletSigner => preparePageSealing({
    prepared, source: file, privateKey, publicKey, issuerDid, bootstrapUrl, encodingStrategy, attested: Boolean(attestPages),
    wallet: walletSigner, pageScalingStrategy, pageLayouts, preparationCache, signal, onProgress,
  });
  async function finish(plan, signer, attestations) {
    const { results: pageSealResults, plans, signingPublicKey, verifiedPages } = await plan.complete({ attestations, signer, progress });
    return finishPdfSeal({
      file, prepared, pageSealResults, plans, pageScalingStrategy, pageLayouts,
      signer, signingPublicKey, verifiedPages, signFinalPdf, signal, onProgress,
    });
  }
  signal?.throwIfAborted();
  if (wallet) {
    return withWalletSigner(wallet, progress, async signer => finish(await prepare(signer), signer));
  }
  const plan = await prepare();
  if (attestPages) return finish(plan, undefined, await attestPages(plan.pages));
  return withLocalSigner({ privateKey, publicKey: publicKey || undefined }, signer => finish(plan, signer));
}

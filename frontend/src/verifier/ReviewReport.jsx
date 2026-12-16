import { createContext, useContext } from "react";
import { downloadJson } from "../restricted/download.js";
import { currentReview, reviewCounts } from "./reviewFindings.js";

export const CredentialEvidence = createContext(null);

export function TestWarning({ test }) {
  return test ? <p className="signer-warning" role="note"><strong>Test certificate or example key</strong> ·
    This signature uses published test material. Do not rely on this as a real document.</p> : null;
}

function decisionsFor(items, decisions) {
  return items.map((item, i) => ({
    reading: i + 1,
    kind: item.layer ? "pdf-text" : item.marking ? "marking" : item.fieldLabel ? "field" : "page",
    ...(item.pdfConflict && { pdfConflict: true }),
    answer: ["matches", "differs", "unsure"].includes(decisions[item.id]) ? decisions[item.id] : "pending",
  }));
}

function signerReview(signers) {
  return signers.groups.map(group => ({
    accountSignature: Boolean(group.identity),
    recognizedByReviewer: signers.answers.get(group.scope) ?? "not-recorded",
  }));
}

export function ReportButton({ makeReport }) {
  const context = useContext(CredentialEvidence);
  function download() {
    const { commit } = JSON.parse(import.meta.env.QRED_REGISTRY_INDEX || "{}");
    downloadJson("qred-review.json", {
      schema: "qred-review-v1", exportedAt: new Date().toISOString(),
      notice: "Unsigned local review record. Reviewer decisions do not authenticate a document.",
      registryBuild: commit ?? null,
      ...context, ...makeReport(),
    });
  }
  return <button type="button" className="photo-overview-link" onClick={download}>Download review report (JSON)</button>;
}

export function SealReport({ signers, pages, queues, reviews, outcome, validCount, expectedPages, exact }) {
  return <ReportButton makeReport={() => ({
    scope: "QRed", signatureChecksPassed: validCount, expectedPages, exactFile: Boolean(exact),
    hiddenTextPages: exact?.hiddenTextPages, uncheckedTextPages: exact?.uncheckedTextPages,
    testMaterial: Boolean(signers.testSigner), signerReview: signerReview(signers),
    review: outcome || "in-progress",
    pages: pages?.map(page => {
      const items = queues.get(page.id) || [];
      const { decisions } = currentReview(reviews[page.id], page);
      return { page: page.page.page_number, pdfPage: page.pdfPageNumber, comparison: page.state,
        pdfText: page.comparison?.pdfLayer?.state ?? "not-checked",
        totals: reviewCounts(items, decisions), readings: decisionsFor(items, decisions) };
    }),
  })} />;
}

export function FieldReport({ pageNumber, layer, counts, items, decisions, matched, fieldCount, failed }) {
  return <ReportButton makeReport={() => ({
    scope: "credential-page", page: pageNumber, pdfText: layer?.state ?? "not-checked",
    fieldCount, fieldsMatchedByOcr: matched, ocrFailed: failed,
    review: counts.pending ? "in-progress" : counts.differs ? "differences" : counts.unsure ? "uncertain" : "reviewed",
    totals: counts, readings: decisionsFor(items, decisions),
  })} />;
}

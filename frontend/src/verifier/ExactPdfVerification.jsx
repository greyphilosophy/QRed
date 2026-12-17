import { pdfTextWarning } from "./scanPdf.js";
import { SealReport } from "./ReviewReport.jsx";
import { useState } from "react";
import { renderPdfPagePhoto } from "./pdfPagePhoto.js";
import { usePdfPagePreview } from "./usePdfPagePreview.js";
import { SignerInformation, useSignerReview } from "./SignerInformation.jsx";
import { VerificationOutcome } from "./VerificationOutcome.jsx";
import "./exactPdfVerification.css";

// The Blob comes only from successful full-file verification. No source PDF,
// cached camera capture, signed thumbnail, or unverified fallback is rendered
// behind this result. Only the selected page's preview is kept in memory.
export function ExactPdfVerification({ proof, results = [], onExternalKeys, renderPage = renderPdfPagePhoto }) {
  const [pageNumber, setPageNumber] = useState(1);
  const signers = useSignerReview(results.filter((page, index) =>
    page.record_id && page.record_id === proof.recordIds?.[index]), onExternalKeys);
  const sealSheets = proof.finalPages - proof.originalPages;
  const { url, error } = usePdfPagePreview(proof.verifiedFile, pageNumber, renderPage);
  return <section className="exact-pdf-check" aria-label="PDF file verification" data-status="matched">
    <h2>Exact sealed PDF — unchanged</h2>
    <VerificationOutcome kind="exact" signerConcern={signers.concern} wallet={signers.wallet} externalKey={signers.external} savedKey={signers.saved} />
    <SignerInformation info={signers} />
    {pdfTextWarning(proof) && <p className="signer-warning" role="note">{pdfTextWarning(proof)}</p>}
    <SealReport exact={proof} signers={signers} validCount={signers.pageCount} expectedPages={proof.originalPages} outcome="exact-file" />
    <section aria-label="Authenticated PDF preview">
      <h3>Authenticated PDF{proof.finalPages === 1 && " · 1 page"}</h3>
      {sealSheets > 0 && <p>
        {proof.originalPages} original {proof.originalPages === 1 ? "page" : "pages"} + {sealSheets} seal {sealSheets === 1 ? "sheet" : "sheets"}
      </p>}
      {proof.finalPages > 1 && <div className="exact-pdf-navigation" role="group" aria-label="PDF pages">
        <button type="button" disabled={pageNumber === 1} onClick={() => setPageNumber(value => value - 1)}>Previous PDF page</button>
        <label>PDF page <input type="number" min="1" max={proof.finalPages} step="1" value={pageNumber}
          onChange={event => {
            const next = Number(event.target.value);
            if (Number.isSafeInteger(next) && next >= 1 && next <= proof.finalPages) setPageNumber(next);
          }} /></label>
        <span>of {proof.finalPages}{pageNumber > proof.originalPages ? " · Seal sheet" : ""}</span>
        <button type="button" disabled={pageNumber === proof.finalPages} onClick={() => setPageNumber(value => value + 1)}>Next PDF page</button>
      </div>}
      {url ? <img src={url} alt={`Authenticated PDF page ${pageNumber} of ${proof.finalPages}`} />
        : !error && <p role="status">Opening authenticated page…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  </section>;
}

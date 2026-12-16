import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_FINAL_PDF_BYTES } from "../finalPdfReceiptFormat.js";
import { CredentialPageReview } from "../verifier/CredentialPageReview.jsx";
import { PageCameraCapture } from "../verifier/PageCameraCapture.jsx";
import { renderPdfPagePhoto } from "../verifier/pdfPagePhoto.js";
import { mdocPaperFields } from "./paperFields.js";
import { matchLabelledFields, matchLicenseFront } from "../verifier/credentialFieldMatch.js";
import { isPaperFile, isPaperPdf } from "../verifier/fileTypes.js";

function PdfPaperReview({ file, ...review }) {
  const [number, setNumber] = useState(1);
  const [count, setCount] = useState(null);
  const [page, setPage] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    renderPdfPagePhoto(file, number, controller.signal, setCount).then(frame => {
      if (!controller.signal.aborted) setPage({ number, frame });
    }).catch(() => {
      if (!controller.signal.aborted) setPage({ number, error: true });
    });
    return () => controller.abort();
  }, [file, number]);
  return <>
    {count > 1 && <div className="photo-actions">
      <button type="button" disabled={number === 1} onClick={() => setNumber(number - 1)}>Previous PDF page</button>
      <span>Page {number} of {count}</span>
      <button type="button" disabled={number === count} onClick={() => setNumber(number + 1)}>Next PDF page</button>
    </div>}
    {page?.number !== number ? <p role="status">Opening PDF page {number}…</p> : page.error ?
      <p role="alert">Could not open this PDF page. Choose a page photo or another PDF.</p> : null}
    <CredentialPageReview {...review} pageNumber={number} pageCount={count} frame={page?.number === number ? page.frame : null} />
  </>;
}

export function MdocPaperComparison({ check, active, onPaper, onFinish }) {
  const fields = useMemo(() => mdocPaperFields(check.result.fields, check.result.docType), [check.result]);
  const skipped = check.result.fields.length - fields.length;
  const missing = check.result.notProvided?.length ?? 0;
  const coverage = check.nearby && <p className="photo-note">
    {!check.result.issuerTrusted && <strong>Issuer authority unknown. </strong>}
    {missing > 0 && <strong>{missing} requested {missing === 1 ? "field was" : "fields were"} not provided. </strong>}
    {skipped > 0 && <>Check the non-text fields by eye under Disclosed fields. </>}
    Matching text alone cannot authenticate the paper.
  </p>;
  return <CredentialPaperComparison fields={fields} coverage={coverage} paper={check.paper} paperRevision={check.paperRevision}
    skipped={skipped} active={active} onPaper={onPaper} onFinish={onFinish} />;
}

export function CredentialPaperComparison({ fields, source, selected, paper, paperRevision, skipped = 0, coverage, active, onPaper, onFinish, barcodeOnly = false, licenseFront = false }) {
  const [camera, setCamera] = useState(false);
  const input = useRef(null);
  const review = { fields, selected, coverage, active, onFinish, barcodeOnly, matchFields: barcodeOnly || licenseFront ? matchLicenseFront : matchLabelledFields };
  useEffect(() => { if (!active) setCamera(false); }, [active]);
  const title = barcodeOnly ? "Compare with front of card" : "Compare with paper";
  return <section className="birth-credential" aria-label={title}>
    {!barcodeOnly && <h3>{title}</h3>}
    {skipped > 0 && (coverage
      ? <p>Check {skipped} non-text {skipped === 1 ? "field" : "fields"} by eye under Disclosed fields.</p>
      : <p>{skipped} disclosed {skipped === 1 ? "field has" : "fields have"} no printed text value to compare.</p>)}
    {fields.length > 0 && <>
      {barcodeOnly ? !paper && <p>Photograph the front or choose a file to compare {fields.length} barcode {fields.length === 1 ? "field" : "fields"} on this device.</p>
        : <p>{paper || source ? "Compare the corresponding fields on this page. Agreement alone cannot identify the record or authenticate the paper." :
        "Printed fields have not been checked. Add the page whose fields you want to compare."}</p>}
      <div className="photo-actions">
        {barcodeOnly && <button type="button" onClick={() => setCamera(true)}>{paper ? "Retake front" : title}</button>}
        <button type="button" onClick={() => input.current.click()}>{paper ? "Replace" : "Choose"} {barcodeOnly ? "front" : "page"} photo or PDF</button>
        {!barcodeOnly && <button type="button" onClick={() => setCamera(true)}>Photograph paper</button>}
        {paper && <button type="button" onClick={() => onPaper(null)}>{barcodeOnly ? "Remove front" : "Remove paper"}</button>}
      </div>
      <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp,application/pdf,.pdf"
        aria-label={barcodeOnly ? "Card front to compare" : "Paper document to compare"} onChange={event => {
          const file = event.target.files?.[0]; event.target.value = "";
          if (file) onPaper(file);
        }} />
      {active && camera && <PageCameraCapture pageLabel="page" separateOriginal cardFront={barcodeOnly} onCapture={onPaper} onClose={() => setCamera(false)} />}
      {source && !paper && <CredentialPageReview {...review} source={source} />}
      {paper && (!isPaperFile(paper) ? <p role="alert">Choose a JPEG, PNG, WebP or PDF.</p> :
        isPaperPdf(paper) ? paper.size > MAX_FINAL_PDF_BYTES ? <p role="alert">Choose a PDF up to 128 MiB.</p> :
          <PdfPaperReview key={paperRevision} file={paper} {...review} /> :
          <CredentialPageReview key={paperRevision} frame={paper} {...review} />)}
    </>}
  </section>;
}

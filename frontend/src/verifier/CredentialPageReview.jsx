import { FieldReport } from "./ReviewReport.jsx";
import { renderPdfPagePhoto } from "./pdfPagePhoto.js";
import { comparePdfLayer } from "./pdfLayer.js";
import { useEffect, useRef, useState } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8 } from "../byteCodec.js";
import { PagePhoto, ReviewTotals } from "./PhotoTextVerification.jsx";
import { ReadingViewer, ReviewPanel } from "./ReviewReading.jsx";
import { currentReview, reviewCounts } from "./reviewFindings.js";
import { usePageReviews } from "./usePageReviews.js";
import { useReviewHistory } from "./useReviewHistory.js";
import BirthDateCheck from "../vc/BirthDateCheck.jsx";
import { readBirthPage } from "../vc/birthPageOcr.js";
import { matchBirthFields } from "../vc/birthPageMatch.js";

const labels = { different: "Possible difference", uncertain: "Check by eye", missing: "Not located",
  match: "OCR match", manual: "Unchecked" };

function pageReview(fields, reading, url, matchFields, failed = false, layer) {
  const fieldsRead = reading ? matchFields(fields, reading) : [];
  const located = fieldsRead.some(field => field.boxes.length);
  const values = located ? fieldsRead : fields.map(field => ({ ...field, status: "manual", boxes: [] }));
  const words = [];
  const items = values.map(field => {
    const { id, label, value, observed, status, boxes, alternatives } = field;
    const highlight = status === "match" ? "matched" : status === "different" ? "different" : "uncertain";
    const wordIndices = boxes.map(bbox => {
      const sourceIndex = words.length;
      words.push({ sourceIndex, text: observed, bbox, status: highlight });
      return sourceIndex;
    });
    const notes = [];
    if (status === "uncertain") notes.push("The reading is uncertain. Check the original page.");
    if (alternatives?.length) notes.push("Other possible readings include " + alternatives.join(", ") + ".");
    return { id, fieldLabel: label, reason: labels[status], status, notes,
      difference: { expected: field.displayValue ?? value, observed, boxes, wordIndices, highlight } };
  });
  function priority(item) {
    if (item.status === "match") return 4;
    if (item.id === "birthDate" || (item.id === "DBB" && item.status === "different")) return 0;
    return item.status === "different" ? 1 : item.status === "uncertain" ? 2 : 3;
  }
  items.sort((a, b) => priority(a) - priority(b));
  if (layer) items.splice(items.filter(item => item.status !== "match").length, 0, ...layer.items);
  const fingerprint = reading
    ? bytesToHex(sha256(utf8.encode(JSON.stringify([reading.width, reading.height, reading.words, layer]))))
    : failed ? "failed" : "manual";
  return { values, items, layer, located, failed, fingerprint, page: { url, width: reading?.width, height: reading?.height,
    page: { content: "" }, comparison: { words } } };
}

export function CredentialPageReview({ pageNumber, pageCount, ...props }) {
  const session = usePageReviews(props.active);
  useEffect(() => { session.manualNavigation(); }, [pageNumber]);
  if (props.selected === false || pageNumber && !props.frame) return null;
  const label = pageCount > 1 ? `Page ${pageNumber} of ${pageCount}` : null;
  return <PageReading key={pageNumber} id={pageNumber ?? 1} label={label} session={session} {...props} />;
}

function PageReading({ fields, frame, source, active, onFinish, matchFields = matchBirthFields, id, label, session, barcodeOnly, coverage }) {
  const [review, setReview] = useState(() => frame || source ? null : pageReview(fields));
  const [progress, setProgress] = useState();
  const [turns, setTurns] = useState(() => session.reviews[id]?.captureId);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!frame && !source) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url;
    async function check() {
      try {
        const capture = frame || source?.photo || await renderPdfPagePhoto(source.file, source.number, signal);
        signal.throwIfAborted();
        const reading = await readBirthPage(capture, { signal, ...(turns !== undefined ? { turns } : {}), onProgress(event) {
          if (!signal.aborted && event.status === "recognizing text") setProgress(event.progress);
        } });
        if (signal.aborted) return;
        url = URL.createObjectURL(reading.preview || capture);
        setReview({ ...pageReview(fields, reading, url, matchFields, false, comparePdfLayer(capture, reading)), turns: reading.turns, preview: reading.preview });
      } catch {
        if (!signal.aborted) setReview(pageReview(fields, null, url, matchFields, true));
      }
    }
    check();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [frame, fields, attempt, matchFields, turns, source?.photo, source?.file, source?.number]);
  function reread() {
    session.forgetReview(id);
    session.manualNavigation();
    setReview(null);
    setProgress();
    setAttempt(attempt + 1);
  }
  if (!review) return <>
    <p role="status">{barcodeOnly ? "Reading the card front on this device…" : "Reading the page and locating signed fields on this device…"}</p>
    <progress max="1" value={progress} aria-label="Printed-text recognition" />
  </>;
  return <>
    {review.failed && <div role="alert"><p>Text recognition failed. Compare the fields by eye or try again.</p>
      <button type="button" onClick={reread}>Read page again</button></div>}
    <FieldReview coverage={coverage} review={review} barcodeOnly={barcodeOnly} active={active} frame={review.preview || frame} onFinish={onFinish} label={label}
      session={session} evidence={{ id, number: source?.number ?? id, comparison: review.fingerprint, captureId: review.turns, reference: fields }}
      onRotate={() => { setTurns(((review.turns ?? 0) + 1) % 4); reread(); }} />
  </>;
}

function focus(ref) {
  ref.current?.focus({ preventScroll: true });
  ref.current?.scrollIntoView?.({ block: "start" });
}

function LicenseSummary({ counts }) {
  const conclusion = counts.differs ? "Differences found" : counts.pending ? "Review incomplete"
    : counts.unsure ? "Inconclusive" : "Fields match";
  return <div className="birth-issuer">
    <p><strong>Document consistency</strong> · {conclusion}</p>
    <p><strong>Issuer authenticity</strong> · Unverified</p>
    <p>Both sides could have been changed together. Matching fields cannot prove who issued the card.</p>
  </div>;
}

function FieldReview({ coverage, review: { values, items, layer, page: photo, located, failed }, barcodeOnly, active, frame, onFinish, onRotate, label, session, evidence }) {
  const page = { ...photo, barcodeOnly };
  const flagged = items.filter(item => item.status !== "match");
  const completeMatch = located && !flagged.length;
  const previous = session.reviews[evidence.id];
  const saved = currentReview(previous, evidence);
  useEffect(() => {
    if (previous && previous !== saved) session.forgetReview(evidence.id);
  }, [previous, saved, evidence.id]);
  const [initial] = useState({ index: 0, summary: completeMatch, all: false });
  const { decisions, position = initial } = saved;
  const [viewer, setViewer] = useState(null);
  const reading = useRef(null), overview = useRef(null), summaryHeading = useRef(null);
  const { index, summary } = position;
  const all = position.all || items.some(item => item.status === "match" && decisions[item.id]);
  const matchSummary = summary && completeMatch && !all;
  const queue = all ? items : flagged;
  const counts = reviewCounts(queue, decisions);
  const item = queue[index];
  const date = values.find(field => field.id === "birthDate")?.value;
  function restore(next) {
    session.manualNavigation();
    setViewer(null);
    session.saveReview(evidence, { position: next });
  }
  const remember = useReviewHistory({ active, position, onRestore: restore });
  function move(nextIndex, showSummary = false, includeAll = all) {
    if (index === nextIndex && summary === showSummary && includeAll === all) {
      focus(reading);
      return;
    }
    const next = { index: nextIndex, summary: showSummary, all: includeAll };
    remember(next);
    restore(next);
  }
  const next = () => index + 1 < queue.length ? move(index + 1) : move(index, true);
  function decide(value, event) {
    session.decide(evidence, item, value, event, next);
  }
  const previousPosition = useRef(position);
  useEffect(() => {
    if (!active) { setViewer(null); return; }
    const moved = previousPosition.current !== position;
    if (matchSummary) {
      if (moved) summaryHeading.current?.focus({ preventScroll: true });
      const result = summaryHeading.current?.closest(".birth-credential");
      (result?.querySelector(".signer-warning") ?? result)?.scrollIntoView?.({ block: "start" });
    } else if (moved) focus(summary ? summaryHeading : item ? reading : overview);
    previousPosition.current = position;
  }, [active, position, summary, matchSummary, item]);
  const resume = queue.findIndex(entry => !decisions[entry.id]);
  const matched = values.filter(value => value.status === "match").length;
  const report = <FieldReport pageNumber={evidence.number} layer={layer} counts={counts} items={queue}
    decisions={decisions} matched={matched} fieldCount={values.length} failed={failed} />;
  const progress = located ? <p className="birth-progress" role="status">{matched} of {values.length} fields matched by OCR · {values.length - matched} flagged</p>
    : !failed && <p className="birth-progress" role="status">No printed fields located. Scan the whole page or compare by eye.</p>;
  const referenceFields = <details className="birth-fields">
    <summary>{barcodeOnly ? "Barcode fields" : "Signed fields"}</summary>
    <dl>{values.map(field => <div className="birth-field" key={field.id} data-field={field.id} data-status={field.status}>
      <dt>{field.label}</dt><dd><bdi>{field.value}</bdi><span>{labels[field.status]}</span></dd>
    </div>)}</dl>
  </details>;
  const reviewAll = matched > 0 && !all &&
    <button type="button" className="photo-overview-link" onClick={() => move(0, false, true)}>Review all fields</button>;
  const summaryTitle = <h3 tabIndex={-1} ref={summaryHeading}>Review summary{label && ` · ${label}`}</h3>;
  if (matchSummary) return <section className="review-summary birth-match" aria-label="Review summary">
    {summaryTitle}
    {progress}
    {barcodeOnly ? <LicenseSummary counts={counts} /> :
      coverage || <p className="photo-note">The signature covers the credential fields. Check the page for changes that text recognition might have missed.</p>}
    {referenceFields}
    <div className="birth-match-actions">
      <button type="button" className="photo-overview-link" onClick={() => move(0)}>View full page</button>
      {reviewAll}
      {onFinish && <button type="button" className="qred-outcome-next" onClick={onFinish}>Check another document</button>}
    </div>
    {report}
  </section>;
  return <section className="photo-result" aria-label="Compare the printed document">
    {!!layer?.items.length && <p className="photo-note">PDF text needs review · {layer.items.length} flagged. Embedded text is not proof of what is visible.</p>}
    {progress}
    {referenceFields}
    {summary ? <section className="review-summary" aria-label="Review summary">
      {summaryTitle}
      {barcodeOnly && <LicenseSummary counts={counts} />}
      {coverage}
      <p className="review-summary-status" role="status">{counts.reviewed} of {counts.total} {layer?.items.length ? "readings" : "fields"} reviewed · {counts.differs} different · {counts.unsure} uncertain</p>
      <ReviewTotals total={counts} />
      {report}
      <button type="button" onClick={() => move(resume < 0 ? 0 : resume)}>{counts.pending ? "Continue review" : "Revisit readings"}</button>
    </section> : <>
      <ReviewPanel page={page} items={queue} index={index} decisions={decisions} contentCount={flagged.length}
        headingRef={reading} onDecision={decide} onEnlarge={page.url ? (mode, opener) => setViewer({ mode, opener }) : undefined}
        autoAdvance={session.autoAdvance} onAutoAdvanceChange={session.onAutoAdvanceChange}
        onPrevious={index > 0 ? () => move(index - 1) : undefined} onNext={next}
        onOverview={page.url ? () => focus(overview) : undefined} onSummary={() => move(index, true)} />
      {page.url && <section className="photo-full-page" aria-label="Full page photo">
        <div className="photo-overview-header"><h4 tabIndex={-1} ref={overview}>Full page</h4>
          <button type="button" onClick={onRotate}>Rotate page</button>
          {item ? <button type="button" onClick={() => focus(reading)}>Back to reading</button>
            : completeMatch && <button type="button" onClick={() => move(0, true)}>Back to summary</button>}
        </div>
        <PagePhoto page={page} contentDifferences={located ? queue.map(entry => entry.difference) : []}
          decisions={queue.map(entry => decisions[entry.id])} finding={item ? index : -1} onFinding={move} showAll
          legend={located ? <ul className="photo-legend" aria-label="Field highlights">
            <li className="matched">Match</li><li className="different">Difference</li><li className="uncertain">Uncertain</li>
          </ul> : <p className="photo-note">No fields could be highlighted.</p>} />
      </section>}
    </>}
    {reviewAll}
    {barcodeOnly ? !summary && <p className="photo-note">Choose Can’t tell if the field is missing or unreadable.</p>
      : <p className="photo-note">The signature covers the credential fields. Check the original page for misread values, missing fields and other changes.</p>}
    {date && <BirthDateCheck frame={frame} date={date} />}
    {active && viewer && item && <ReadingViewer page={page} item={item} decision={decisions[item.id]}
      initialMode={viewer.mode} opener={viewer.opener} onClose={() => setViewer(null)} />}
  </section>;
}

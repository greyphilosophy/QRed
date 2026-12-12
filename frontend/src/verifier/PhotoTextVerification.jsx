/* eslint-disable no-unused-vars */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PageEvidenceVerification } from "./PageEvidenceVerification.jsx";
import { PageCameraCapture } from "./PageCameraCapture.jsx";
import { createPageTextChecks } from "./pageTextChecks.js";
import { ExternalLookup } from "../external/ExternalLookup.jsx";
import { planLookup } from "../external/providers.js";
import { lookupTarget } from "../external/nativeKey.js";
import { decodeSeal } from "../qredVerifier.js";
import { photoProcessingMessage } from "./photoStatus.js";
import { OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";
import { checksSealedData, createReviewItems, currentReview, reviewCounts, reviewTone, REVIEW_DECISIONS } from "./reviewFindings.js";
import { ReadingViewer, ReviewPanel, RecognitionDetails } from "./ReviewReading.jsx";
import { ImageZoom } from "./ImageZoom.jsx";
import { ExactPdfVerification } from "./ExactPdfVerification.jsx";
import { SignerInformation, useSignerReview } from "./SignerInformation.jsx";
import { VerificationOutcome } from "./VerificationOutcome.jsx";
import { pdfReceiptNotice } from "./pdfFileCheck.js";
import { usePdfPagePreview } from "./usePdfPagePreview.js";
import { useReviewHistory } from "./useReviewHistory.js";
import "./photoTextVerification.css";

const EMPTY = [];
const labels = {
  missing: "Printed text not checked — capture the whole page",
  queued: "Printed text waiting to be checked",
  reading: "Reading printed text…",
  matches: "Recognized text matches the signed text",
  differences: "Review needed — compare the marked text",
  uncertain: "Some readings need review",
  unreadable: "No text could be read — retake this page",
  error: "Text check could not finish — retry or retake",
};
const stateLabel = page => page.state === "matches" && page.comparison?.baselineMatchCount
  ? "Text check matches the sealed page, including its original OCR readings" : labels[page.state];
const pageStateMark = { matches: "✓", differences: "!", uncertain: "?", unreadable: "!", error: "!" };
const wordLabels = { matched: "Matching text", different: "Different or extra text", uncertain: "Uncertain reading" };
const wordLabel = word => word.matchedSourcePixels ? "Matches sealing-time OCR" : wordLabels[word.status];
const pageName = page => page.pdf ? `Page ${page.page_number} of ${page.page_count}` : "Signed text";
const reviewPosition = (page, index, summary = false) => page ? {
  pageId: page.id, comparison: page.comparison, captureId: page.captureId, reference: page.reference, index, summary,
} : null;

function documentReviewOrder(pages, queues, reviews) {
  const sealed = [], extra = [];
  for (const page of pages) {
    const { decisions } = currentReview(reviews[page.id], page);
    queues.get(page.id).forEach((item, index) => {
      const fromSeal = checksSealedData(item);
      const group = fromSeal ? sealed : extra;
      group.push({ page, index, fromSeal, decision: decisions[item.id] });
    });
  }
  return [...sealed, ...extra];
}

export function PhotoTextVerification({ session = 0, pdfCheck, ...props }) {
  const receiptHeading = useRef(null);
  if (pdfCheck?.busy) return <section className="photo-check" aria-label="PDF file verification" data-status="pending">
    <h2>Document check</h2><p role="status">Checking this PDF before reading its page text…</p>
  </section>;
  if (pdfCheck?.proof?.status === "matched") return <ExactPdfVerification
    key={`${session}:${pdfCheck.uploadId}:${pdfCheck.proof.sha256}`} proof={pdfCheck.proof} results={props.results} />;
  const receiptNotice = pdfReceiptNotice(pdfCheck?.receiptStatus);
  return <>{pdfCheck?.receiptStatus && <section aria-label="PDF file verification" data-status={pdfCheck.receiptStatus}>
    {receiptNotice && <p ref={receiptHeading} className="photo-note" role={pdfCheck.receiptStatus === "invalid" ? "alert" : "status"}>{receiptNotice}</p>}
  </section>}
    <PageChecks key={`${session}:${pdfCheck?.uploadId || 0}`} {...props} session={session} receiptHeading={receiptHeading} /></>;
}

function PageChecks({ receiptHeading, onExternalKeys, results = EMPTY, seals = EMPTY, scanPhotos = EMPTY, captureNotice = "", scanning = false, verifying = false, active = true,
  checks: providedChecks, onReplacePhoto, onFinish, onScanMore, onChooseMore, addingPage = false, collectionProgress, session, publicKey = "" }) {
  const [checks] = useState(() => providedChecks || createPageTextChecks());
  const snapshot = useSyncExternalStore(checks.subscribe, checks.getSnapshot);
  const [selected, setSelected] = useState(""), [retake, setRetake] = useState(null);
  const [reviews, setReviews] = useState({}), [showSummary, setShowSummary] = useState(false), [viewer, setViewer] = useState(null);
  const [autoAdvance, setAutoAdvance] = useState(true), [reviewDeparture, setReviewDeparture] = useState(null);
  const summaryHeading = useRef(null), focusFinding = useRef(false), autoAdvanced = useRef(false);
  const selectedByUser = useRef(false), heading = useRef(null), focusPage = useRef(null);
  const findingHeading = useRef(null), overviewHeading = useRef(null);
  useEffect(() => {
    if (active) return;
    autoAdvanced.current = false;
    // Keep the review and reading position, but release camera resources and
    // modal focus/scroll locks when another task view is shown. Returning to
    // this view must not reopen a camera without a fresh retake action.
    setRetake(null); setViewer(null);
    focusPage.current = null; focusFinding.current = false;
  }, [active]);
  useEffect(() => { checks.update(results, scanPhotos, { scanning, verifying }); }, [checks, results, scanPhotos, scanning, verifying]);
  useEffect(() => () => { if (!providedChecks) checks.dispose(); }, [checks, providedChecks]);
  const pages = useMemo(() => [...snapshot.pages].sort((a, b) => (a.page.page_number ?? 0) - (b.page.page_number ?? 0)), [snapshot.pages]);
  const page = pages.find(item => item.id === selected) || pages[0];
  const signers = useSignerReview(results);
  const [reviewedScope, setReviewedScope] = useState(null);
  const signerHeading = useRef(null), checkStart = useRef(null);
  const showSigner = signers.pageCount > 0 && reviewedScope !== signers.scope;
  const pdfPreview = usePdfPagePreview(showSigner ? null : page?.pdfFile, page?.pdfPageNumber);
  const previewPage = page?.pdfFile ? { ...page, url: pdfPreview.url } : page;
  const queues = useMemo(() => new Map(pages.map(item => [item.id, createReviewItems(item.comparison)])), [pages]);
  const order = useMemo(() => documentReviewOrder(pages, queues, reviews), [pages, queues, reviews]);
  const items = queues.get(page?.id) || EMPTY;
  const review = page ? currentReview(reviews[page.id], page) : { index: 0, decisions: {} };
  const activeFinding = Math.min(review.index, Math.max(0, items.length - 1));
  const position = showSigner ? { step: "signer" } : reviewPosition(page, activeFinding, showSummary);
  const remember = useReviewHistory({ active, position: { ...position, scope: signers.scope },
    onRestore: restorePosition, isValid: entry => verifying || (entry.scope === signers.scope &&
      (entry.step || pageAtPosition(entry))) });
  const rememberReview = next => remember({ ...next, scope: signers.scope });
  useEffect(() => {
    if (!active || !showSigner || scanning || verifying) return;
    signerHeading.current?.focus({ preventScroll: true });
    (receiptHeading.current || checkStart.current)?.scrollIntoView?.({ block: "start" });
  }, [active, showSigner, signers.scope, scanning, verifying]);
  useEffect(() => {
    setReviewDeparture(previous => previous && pageAtPosition(previous.from) && pageAtPosition(previous.to) ? previous : null);
    setReviews(previous => {
      const kept = Object.fromEntries(Object.entries(previous).filter(([id, saved]) => {
        const current = pages.find(item => item.id === id);
        return current && currentReview(saved, current) === saved;
      }));
      return Object.keys(kept).length === Object.keys(previous).length ? previous : kept;
    });
  }, [pages]);
  useEffect(() => {
    if (!active || selectedByUser.current || scanning || verifying) return;
    const priority = item => item.state === "differences" ? 4 : ["unreadable", "error"].includes(item.state) ? 3
      : item.state === "uncertain" ? (item.comparison?.markings?.length || item.comparison?.contrastAssisted ? 1 : 2) : 0;
    const firstSealedPage = pages.find(item => queues.get(item.id).some(checksSealedData));
    const issue = firstSealedPage || [...pages].sort((a, b) => priority(b) - priority(a))[0];
    if (issue && issue.id !== selected && (firstSealedPage || priority(issue) ||
        pages.some(item => (item.url || item.pdfFile) && item.state === "matches"))) {
      focusPage.current = issue.id;
      setSelected(issue.id);
    }
  }, [active, pages, queues, scanning, verifying, selected]);
  useEffect(() => {
    if (!active || showSigner || focusPage.current !== page?.id || !heading.current) return;
    focusPage.current = null;
    heading.current.focus({ preventScroll: true });
    heading.current.closest(".photo-result")?.scrollIntoView?.({ block: "start" });
  }, [active, page?.id, pages, showSummary, showSigner]);
  useEffect(() => {
    if (!active || showSigner || !focusFinding.current || !findingHeading.current || showSummary) return;
    focusFinding.current = false;
    findingHeading.current.focus({ preventScroll: true });
    findingHeading.current.scrollIntoView?.({ block: "start" });
  }, [active, activeFinding, page?.id, showSummary, showSigner]);
  useEffect(() => {
    if (!active || showSigner || !showSummary) return;
    summaryHeading.current?.focus({ preventScroll: true });
    summaryHeading.current?.scrollIntoView?.({ block: "start" });
  }, [active, showSummary, showSigner]);
  function saveReview(target, changes) {
    setReviews(previous => ({ ...previous, [target.id]: { ...currentReview(previous[target.id], target),
      comparison: target.comparison, captureId: target.captureId, reference: target.reference, ...changes } }));
  }
  function pageAtPosition(position) {
    const target = pages.find(item => item.id === position.pageId);
    if (!target || target.comparison !== position.comparison || target.captureId !== position.captureId
      || target.reference !== position.reference) return;
    const targetItems = queues.get(target.id) || EMPTY;
    if (position.index < 0 || position.index >= Math.max(1, targetItems.length)) return;
    return target;
  }
  function continueToPages() {
    rememberReview({ step: "pages" });
    setReviewedScope(signers.scope);
    setShowSummary(false);
    focusPage.current = page?.id;
  }
  function restorePosition(position) {
    if (verifying) return;
    autoAdvanced.current = false;
    if (position.step === "signer") {
      setReviewedScope(null); setViewer(null); setRetake(null); setShowSummary(false);
      return;
    }
    setReviewedScope(signers.scope);
    if (position.step === "pages") {
      setShowSummary(false); focusPage.current = page?.id;
      return;
    }
    const target = pageAtPosition(position);
    if (!target) return;
    const targetItems = queues.get(target.id) || EMPTY;
    selectedByUser.current = true;
    saveReview(target, { index: position.index });
    setSelected(target.id); setShowSummary(position.summary); setViewer(null); setRetake(null);
    focusFinding.current = !position.summary && targetItems.length > 0;
    focusPage.current = !position.summary && !targetItems.length ? target.id : null;
  }
  function selectPage(id, index, departure = null) {
    autoAdvanced.current = false;
    const next = pages.find(item => item.id === id);
    if (!next) return;
    const nextIndex = Math.min(index ?? currentReview(reviews[id], next).index, Math.max(0, (queues.get(id)?.length || 0) - 1));
    if (id !== page?.id || nextIndex !== activeFinding || showSummary) rememberReview(reviewPosition(next, nextIndex));
    if (index !== undefined) saveReview(next, { index: nextIndex });
    setReviewDeparture(departure);
    selectedByUser.current = true;
    focusPage.current = id; setSelected(id); setShowSummary(false); setViewer(null);
    focusFinding.current = index !== undefined && (queues.get(id)?.length || 0) > 0;
    if (id === page?.id && !showSummary && nextIndex === activeFinding) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.closest(".photo-result")?.scrollIntoView?.({ block: "start" });
      focusPage.current = null;
    }
  }
  function selectFinding(index) {
    autoAdvanced.current = false;
    if (!page || !items[index]) return;
    if (index !== activeFinding) rememberReview(reviewPosition(page, index));
    selectedByUser.current = true;
    saveReview(page, { index });
    focusFinding.current = true;
    if (index === activeFinding) {
      findingHeading.current?.focus({ preventScroll: true });
      findingHeading.current?.scrollIntoView?.({ block: "start" });
      focusFinding.current = false;
    }
  }
  function decide(value, event) {
    if (autoAdvanced.current && event?.detail > 1) return;
    saveReview(page, { decisions: { ...review.decisions, [items[activeFinding].id]: value } });
    if (autoAdvance && value !== undefined) {
      nextReading(nextAfterDecision);
      autoAdvanced.current = true;
    } else autoAdvanced.current = false;
  }
  function openSummary() {
    autoAdvanced.current = false;
    if (!showSummary) rememberReview(reviewPosition(page, activeFinding, true));
    selectedByUser.current = true; setShowSummary(true); setViewer(null);
  }
  function openUnreviewed(target) {
    const nextItems = queues.get(target.id) || [], saved = currentReview(reviews[target.id], target);
    const pending = nextItems.findIndex(item => !saved.decisions[item.id]);
    const uncertain = nextItems.findIndex(item => saved.decisions[item.id] === "unsure");
    const index = pending >= 0 ? pending : uncertain >= 0 ? uncertain : saved.index;
    selectPage(target.id, index);
  }
  const positionIndex = order.findIndex(step => step.page === page && step.index === activeFinding);
  const previous = positionIndex > 0 ? order[positionIndex - 1] : null;
  const following = positionIndex < 0 ? order : [...order.slice(positionIndex + 1), ...order.slice(0, positionIndex)];
  const available = following.filter(step => step.page === page ? step.index === activeFinding + 1 : !step.decision);
  const next = available[0];
  const nextAfterDecision = available.find(step => step.fromSeal) || next;
  const departedReading = reviewDeparture && reviewDeparture.to.pageId === page?.id && reviewDeparture.to.index === activeFinding
    && pageAtPosition(reviewDeparture.to) && pageAtPosition(reviewDeparture.from) ? reviewDeparture.from : null;
  function previousReading() {
    if (departedReading) selectPage(departedReading.pageId, departedReading.index);
    else if (previous && previous.page === page) selectFinding(previous.index);
    else if (previous) selectPage(previous.page.id, previous.index);
    else { rememberReview({ step: "signer" }); setReviewedScope(null); }
  }
  function nextReading(target) {
    if (target && target.page === page) selectFinding(target.index);
    else if (target) selectPage(target.page.id, target.index, { from: reviewPosition(page, activeFinding), to: reviewPosition(target.page, target.index) });
    else openSummary();
  }
  function viewFullPage() {
    overviewHeading.current?.scrollIntoView?.({ block: "start" });
    overviewHeading.current?.focus({ preventScroll: true });
  }
  function enlarge(mode, opener) { setViewer({ mode, opener, pageId: page.id, comparison: page.comparison }); }
  function pageProgress(item) {
    const queue = queues.get(item.id) || [];
    return queue.length ? `${reviewCounts(queue, currentReview(reviews[item.id], item).decisions).reviewed}/${queue.length} reviewed` : "";
  }
  const comparison = page?.comparison;
  const contentDifferences = comparison?.differences.filter(d => !d.typography && !d.spacing && !d.review) || [];
  const difficultReading = items.length > 0 && comparison?.words.length >= 5 &&
    comparison.words.filter(word => word.status === "uncertain" || word.confidence < OCR_REVIEW_THRESHOLD).length >
      comparison.words.length * 0.3;
  const validPages = results.filter(result => result.status === "VALID" && result.signature_valid === true);
  const unscanned = collectionProgress?.pagesTotal
    ? collectionProgress.pagesCollected < collectionProgress.pagesTotal
    : validPages.reduce((max, result) => Math.max(max, result.page_count || 0), 0) > validPages.length;
  const needsMorePages = unscanned || results.some(result => result.status === "INCOMPLETE");
  const unauthenticated = results.some(result => !["VALID", "INCOMPLETE"].includes(result.status));
  const candidate = active && !scanning && !verifying && onExternalKeys && lookupTarget(results);
  const target = candidate?.issuer_did && !planLookup(candidate.issuer_did) ? null : candidate;
  const expectedPages = Math.max(validPages.length, Number(collectionProgress?.pagesTotal) || 0,
    ...results.map(result => Number(result.page_count) || 0));
  const addPageActions = needsMorePages && <AddPageActions onScan={onScanMore} onChoose={onChooseMore}
    disabled={addingPage} scanning={scanning} />;
  return <section ref={checkStart} className="photo-check" aria-label="Document check">
    <h2>Document check</h2>
    {target && <ExternalLookup key={target.scope} identifier={target.issuer_did} onKeys={onExternalKeys} />}
    {!pages.length && !target && unauthenticated && !scanning && !verifying && <VerificationOutcome kind="unauthenticated"
      pagesAuthenticated={validPages.length} pagesExpected={expectedPages} />}
    {collectionProgress?.documentWarning && !verifying && <p className="photo-summary" role="alert">{collectionProgress.documentWarning}</p>}
    {captureNotice && <p role="status">{captureNotice}</p>}
    {snapshot.preparing && <p role="status">Preparing text recognition on this device…</p>}
    {snapshot.error && <div role="alert"><p>{snapshot.error}</p><button onClick={() => checks.prepare().catch(() => {})}>Retry text recognition</button></div>}
    {!target && !pages.length && !validPages.length && <p>Frame each whole page to begin. A seal alone does not check the surrounding printed text.</p>}
    {collectionProgress?.complete && !verifying && <p role="status">{collectionProgress.message}</p>}
    {scanning && !collectionProgress?.finished && pages.length > 0 &&
      <p role="status">Show the next page, or review the pages captured so far.</p>}
    {verifying ? <p role="status">Checking seals… Printed-text results are pending.</p> : <>
      {results.filter(result => result.status !== "VALID").map((result, index) => <p className="photo-summary" key={result.document_id || index}>
        {result.status === "INCOMPLETE" ? "This page needs more seal pieces. Keep scanning." :
          result.status === "INVALID" ? "Seal verification failed. Do not rely on this seal." :
            "This seal has not been authenticated. Printed text has not been checked."}
      </p>)}
      {unscanned && <p className="photo-summary">Other pages have not been checked. You can review the pages captured so far.</p>}
      {showSigner && <>
        <SignerInformation info={signers} headingRef={signerHeading} onContinue={continueToPages} />
        {addPageActions}
      </>}
      {!showSigner && showSummary && <ReviewSummary signers={signers} pages={pages} queues={queues} reviews={reviews} headingRef={summaryHeading}
        incomplete={unscanned || scanning || Boolean(collectionProgress?.documentWarning) || results.some(result => result.status !== "VALID" || result.signature_valid !== true)}
        validCount={validPages.length} expectedPages={expectedPages} unauthenticated={unauthenticated}
        resumePage={(order.find(step => !step.decision) || order.find(step => step.decision === "unsure"))?.page}
        onSelect={openUnreviewed} onFinish={onFinish} addPageActions={addPageActions} />}
      {!showSigner && !showSummary && !page && addPageActions}
      {page && !showSigner && !showSummary && <section className="photo-result" onPointerDown={() => { selectedByUser.current = true; }}
        onKeyDown={() => { selectedByUser.current = true; }} aria-label={`Review ${pageName(page.page)}`}>
        <div className="photo-review-header">
          <h3 ref={heading} tabIndex={-1}>{pageName(page.page)} <span className="photo-note">· Seal: authenticated</span></h3>
          <nav aria-label="Page checks" className="page-check-list">
            {pages.length <= 5 ? pages.map(item => <button type="button" key={item.id}
              className={`page-check-status ${item.state}`} title={stateLabel(item)} aria-pressed={page.id === item.id}
              aria-label={`${pageName(item.page)} · Seal authenticated · ${stateLabel(item)}${pageProgress(item) ? ` · ${pageProgress(item)}` : ""}`}
              onClick={() => selectPage(item.id)}>{item.page.page_number ? `Page ${item.page.page_number}` : "Signed text"}
              <span aria-hidden="true" className="page-state-mark">{queues.get(item.id)?.length
                ? pageProgress(item) : pageStateMark[item.state]}</span>
              <span className="sr-only"> · {stateLabel(item)}</span></button>)
              : <select aria-label="Choose a page to review" value={page.id} onChange={event => selectPage(event.target.value)}>
                {pages.map(item => <option key={item.id} value={item.id} className={`page-check-status ${item.state}`}>{pageName(item.page)} · {pageProgress(item) || stateLabel(item)}</option>)}
              </select>}
          </nav>
        </div>
        {(!items.length || !["matches", "differences", "uncertain"].includes(page.state)) && <p className={`photo-summary ${page.state}`} role={page.state === "reading" ? "status" : undefined}>
          {page.state === "reading" ? photoProcessingMessage(page.progress) : <>{!["missing", "queued"].includes(page.state) &&
            <span className="review-status-label">Printed text: </span>}{stateLabel(page)}</>}</p>}
        {page.state === "reading" && <progress max="1" value={page.progress ?? undefined} aria-label="Printed-text recognition" />}
        {page.error && <p role="alert">{page.error}</p>}
        {comparison && <>
          <ReviewPanel page={previewPage} items={items} index={activeFinding} decisions={review.decisions}
            contentCount={contentDifferences.length} headingRef={findingHeading} onDecision={decide} onEnlarge={enlarge}
            autoAdvance={autoAdvance} onAutoAdvanceChange={value => { autoAdvanced.current = false; setAutoAdvance(value); }}
            phaseLabel={order[positionIndex]?.fromSeal ? "Check the seal against the document" : "Check for extra text or marks"}
            previousLabel={!previous && !departedReading ? "Previous step, signer information" : "Previous reading"}
            onPrevious={previousReading} onNext={() => nextReading(next)} nextPage={next && next.page !== page} onOverview={viewFullPage} onSummary={openSummary} />
          {difficultReading && <p className="photo-note reading-caution">Many characters could not be read reliably. Inspect the marked text on the paper; recognition errors can look like changes.</p>}
        </>}
        {addPageActions}
        {(page.url || page.pdfFile) && <section className="photo-full-page" aria-label="Full page photo">
          <div className="photo-overview-header">
            <h4 ref={overviewHeading} tabIndex={-1}>Full page</h4>
            {page.file && !page.pdfPage && !page.pdfFile && <button type="button" disabled={page.state === "reading"}
              onClick={() => checks.rotate(page.id)}>Rotate page</button>}
            {items.length > 0 && <button type="button" onClick={() => selectFinding(activeFinding)}>Back to reading</button>}
          </div>
          {pdfPreview.error && <p role="alert">{pdfPreview.error}</p>}
          <PagePhoto key={`${page.id}:${page.captureId}`} page={previewPage} contentDifferences={items.map(item => ({ ...item.difference,
            wordIndices: item.source === "current" ? item.difference.wordIndices : [] }))} decisions={items.map(item => review.decisions[item.id])}
            finding={activeFinding} onFinding={selectFinding} />
        </section>}
        <div className="photo-actions">
          {onReplacePhoto && <button type="button" onClick={() => setRetake(page.page)}>{page.page.seal_sheet
            ? `Photograph original page ${page.page.page_number}` : "Retake this page"}</button>}
          {["error", "unreadable"].includes(page.state) && <button onClick={() => checks.retry(page.id)}>Read page again</button>}
          {!comparison && <button type="button" onClick={openSummary}>Review summary</button>}
        </div>
        {comparison && !items.length && <button type="button" onClick={() => nextReading(next)}>
          {next ? "Next page to review" : "Review summary"}</button>}
        {comparison && <p className="photo-note">Text recognition can miss or misread marks. Check important numbers and unmarked areas. Photographs and handwriting need visual review.</p>}
        {items.length > 0 && <RecognitionDetails key={`${page.id}:${page.captureId}:${items[activeFinding].id}`}
          item={items[activeFinding]} index={activeFinding} total={items.length} />}
      </section>}
    </>}
    {active && !showSigner && viewer && previewPage?.url && viewer.pageId === page.id && viewer.comparison === page.comparison && <ReadingViewer
      page={previewPage} item={items[activeFinding]} decision={review.decisions[items[activeFinding]?.id]}
      initialMode={viewer.mode} opener={viewer.opener} onClose={() => setViewer(null)} />}
    {!showSigner && validPages.some(result => result.evidence) && <details open={!pages.length}>
      <summary>Compare the signed visual reference</summary>
      <PageEvidenceVerification readings={pages} results={results} scanPhotos={scanPhotos} session={session} onRetake={onReplacePhoto ? setRetake : undefined} />
    </details>}
    {active && !showSigner && retake && <PageCameraCapture pageLabel={pageName(retake)} separateOriginal={Boolean(retake.seal_sheet)} publicKey={publicKey} onClose={() => setRetake(null)}
      seals={seals.filter(seal => decodeSeal(seal)?.document_id === retake.document_id)}
      onCapture={file => { onReplacePhoto?.(retake.document_id, file); selectedByUser.current = true; setSelected(retake.document_id); }} />}
    <details><summary>Prepare for offline checking</summary>
      <p>Load the text reader and PDF checking code while connected, then keep this tab open. QRed caches public resources, including the issuer list when enabled. Documents stay in this session.</p>
      <button type="button" disabled={snapshot.offlineReady || snapshot.offlinePreparing} onClick={() => checks.prepareOffline().catch(() => {})}>
        {snapshot.offlineReady ? "Offline text checking ready" : "Prepare offline checking"}
      </button>
      {snapshot.offlineError && <p role="alert">{snapshot.offlineError}</p>}
    </details>
    <p className="photo-note">QRed compares printed English text with the authenticated seal. Images and text stay in this session; QRed does not save them to your photo library or send them to a server.</p>
  </section>;
}

function AddPageActions({ onScan, onChoose, disabled, scanning }) {
  if (!onScan && !onChoose) return null;
  return <div className="review-add-page" role="group" aria-label="Add missing pages">
    {onScan && <button type="button" disabled={disabled} onClick={onScan}>{scanning ? "Return to camera" : "Scan next page"}</button>}
    {onChoose && <button type="button" disabled={disabled} onClick={onChoose}>Choose next page</button>}
  </div>;
}

export function ReviewTotals({ total }) {
  return <dl className="review-totals">
    <div><dt>{REVIEW_DECISIONS.matches}</dt><dd>{total.matches}</dd></div>
    <div><dt>{REVIEW_DECISIONS.differs}</dt><dd>{total.differs}</dd></div>
    <div><dt>{REVIEW_DECISIONS.unsure}</dt><dd>{total.unsure}</dd></div>
    <div><dt>No decision yet</dt><dd>{total.pending}</dd></div>
  </dl>;
}

function ReviewSummary({ signers, pages, queues, reviews, headingRef, incomplete, validCount, expectedPages, unauthenticated,
  resumePage, onSelect, onFinish, addPageActions }) {
  const rows = pages.map(page => ({ page, counts: reviewCounts(queues.get(page.id) || [], currentReview(reviews[page.id], page).decisions) }));
  const total = rows.reduce((all, row) => {
    for (const key of Object.keys(all)) all[key] += row.counts[key];
    return all;
  }, { total: 0, reviewed: 0, matches: 0, differs: 0, unsure: 0, pending: 0 });
  const unfinished = rows.filter(({ page }) => !page.comparison || ["error", "unreadable"].includes(page.state));
  // Unexpected unqueued OCR uncertainty must never produce a green finish.
  const unreviewableFlags = rows.some(({ page, counts }) => !counts.total && ["differences", "uncertain"].includes(page.state));
  const outcome = unauthenticated ? "unauthenticated" : incomplete || unfinished.length || unreviewableFlags ? "incomplete"
    : total.pending ? null : total.unsure || total.differs ? "concerns" : "reviewed";
  const title = incomplete || unfinished.length || unreviewableFlags ? "Document check incomplete" : total.pending ? "Review in progress"
    : !total.total ? "No flagged readings to review" : total.unsure ? "Review finished with unclear readings"
      : total.differs ? "Review finished — discrepancies recorded" : "All flagged readings reviewed";
  const next = resumePage || (unfinished[0]
    || rows.find(row => !row.counts.total && ["differences", "uncertain"].includes(row.page.state))
    || rows.find(row => row.counts.total))?.page;
  const allClear = outcome === "reviewed";
  return <section className="review-summary" aria-label="Review summary">
    <h3 ref={headingRef} tabIndex={-1}>Review summary</h3>
    {outcome && <VerificationOutcome kind={outcome} signerConcern={signers.concern} externalKey={signers.external} pagesAuthenticated={validCount}
      pagesExpected={expectedPages} attentionCount={total.differs + total.unsure + total.pending} />}
    <SignerInformation info={signers} />
    <p className="review-summary-status" role="status">{title}</p>
    <p><strong>Seal checks:</strong> {validCount} authenticated page{validCount === 1 ? "" : "s"}.</p>
    {incomplete && <p className="photo-note">Some pages or seals still need checking. This summary covers the available readings.</p>}
    {addPageActions}
    {unfinished.length > 0 && <p className="photo-note">Text checking is unfinished on {unfinished.length} page{unfinished.length === 1 ? "" : "s"}.</p>}
    {total.total > 0 && <>
      <h4>Your observations</h4>
      <p>{total.reviewed} of {total.total} review decisions recorded.</p>
      <ReviewTotals total={total} />
    </>}
    <div className="photo-actions">{next && <button type="button" className={allClear ? "photo-overview-link" : undefined}
      onClick={() => onSelect(next)}>{total.pending || total.unsure || unfinished.length || unreviewableFlags ? "Continue review" : "Revisit readings"}</button>}
      {onFinish && <button type="button" className={allClear ? "qred-outcome-next" : "photo-overview-link"}
        onClick={onFinish}>Check another document</button>}</div>
    <ul className="review-page-results">{rows.map(({ page, counts }) => <li key={page.id}>
      <button type="button" onClick={() => onSelect(page)}><strong>{pageName(page.page)}</strong><span>{counts.total
        ? `${counts.reviewed}/${counts.total} reviewed · ${counts.pending} undecided · ${counts.unsure} unclear`
        : stateLabel(page)}</span></button>
    </li>)}</ul>
    {onFinish && <p className="photo-note">Checking another document clears this session and its review decisions.</p>}
    <p className="photo-note">These decisions are your observations, separate from seal authentication. Text recognition does not check every mark, image, or handwritten addition; inspect the whole page too.</p>
    {total.total > 0 && <p className="photo-note">Review decisions stay in this session. You can revisit and change them; a new photo needs a new review.</p>}
  </section>;
}

export function PagePhoto({ page, contentDifferences, decisions = [], finding, onFinding, showAll = false, legend }) {
  const { comparison } = page;
  const [showMatches, setShowMatches] = useState(showAll), [selectedWord, setSelectedWord] = useState(null);
  const [zoom, setZoom] = useState(1);
  const wordToFinding = new Map();
  contentDifferences.forEach((item, i) => (item.wordIndices || []).forEach(index => wordToFinding.set(index, i)));
  const tone = index => reviewTone(decisions[index], contentDifferences[index]?.highlight);
  function wordTone(word) {
    const index = wordToFinding.get(word.sourceIndex);
    return word.status === "matched" && !contentDifferences[index]?.highlight ? "matched" : tone(index);
  }
  const allWords = comparison?.words.filter(word => word.bbox) || EMPTY;
  const visibleWords = allWords.filter(word => showMatches || word.status !== "matched" || wordTone(word) !== "matched");
  const regionKey = (box, index) => `${index}:${box.x0}:${box.y0}:${box.x1}:${box.y1}`;
  const wordRegions = new Set(visibleWords.filter(word => wordToFinding.has(word.sourceIndex))
    .map(word => regionKey(word.bbox, wordToFinding.get(word.sourceIndex))));
  const extraRegions = contentDifferences.flatMap((d, index) => (d.highlight === "matched" ? [] : d.boxes || [])
    .filter(box => !wordRegions.has(regionKey(box, index))).map(box => ({ box, index })));
  function selectWord(word) {
    if (wordToFinding.has(word.sourceIndex)) selectRegion(wordToFinding.get(word.sourceIndex));
    else setSelectedWord(word);
  }
  function selectRegion(index) { setSelectedWord(null); onFinding(index); }
  useEffect(() => { setSelectedWord(null); }, [finding]);
  const activate = callback => event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); callback(); }
  };
  function selectNearby(event) {
    // Keep the drawn boxes exact. Resolve taps in the surrounding 22 CSS pixels
    // by distance to the ink, so overlapping touch areas do not steal a reading.
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const sx = bounds.width / page.width, sy = bounds.height / page.height;
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    const targets = [
      ...visibleWords.map(word => ({ box: word.bbox, select: () => selectWord(word) })),
      ...extraRegions.map(({ box, index }) => ({ box, select: () => selectRegion(index) })),
    ].map(target => {
      const { box } = target;
      const dx = Math.max(box.x0 * sx - x, 0, x - box.x1 * sx);
      const dy = Math.max(box.y0 * sy - y, 0, y - box.y1 * sy);
      return { ...target, dx, dy, distance: dx * dx + dy * dy,
        center: (x - (box.x0 + box.x1) * sx / 2) ** 2 + (y - (box.y0 + box.y1) * sy / 2) ** 2 };
    }).filter(target => target.dx <= 22 && target.dy <= 22)
      .sort((a, b) => a.distance - b.distance || a.center - b.center);
    targets[0]?.select();
  }
  const clickTarget = callback => event => { event.stopPropagation(); callback(); };
  return <>
    <div className={`photo-scroll${zoom > 1 ? " zoomed" : ""}`}><div className="photo-stage" onClick={selectNearby}
      style={{ "--photo-ratio": page.width && page.height ? page.width / page.height : undefined, "--photo-zoom": zoom }}>
      {page.url && <img src={page.url} alt="Page photo being compared with signed text" />}
      {comparison && <svg viewBox={`0 0 ${page.width} ${page.height}`} aria-label="Text comparison highlights">
        {visibleWords.map((word, index) => <rect key={index}
          className={`photo-word ${wordTone(word)}${wordToFinding.get(word.sourceIndex) === finding ? " current-finding" : ""}`}
          x={word.bbox.x0} y={word.bbox.y0} width={word.bbox.x1 - word.bbox.x0} height={word.bbox.y1 - word.bbox.y0}
          role="button" tabIndex={0} aria-label={`${wordLabel(word)}: ${word.text}`}
          onClick={clickTarget(() => selectWord(word))} onKeyDown={activate(() => selectWord(word))} />)}
        {/* A word and its review item share one hit target. Extra region
            targets are for locations without that clickable OCR word. */}
        {extraRegions.map(({ box, index: i }, j) => <rect key={`missing-${i}-${j}`}
          className={`photo-word ${tone(i)} missing-region${i === finding ? " current-finding" : ""}`}
          x={box.x0} y={box.y0} width={box.x1 - box.x0} height={box.y1 - box.y0}
          role="button" tabIndex={0} aria-label={`Reading ${i + 1}: ${contentDifferences[i].expected || contentDifferences[i].observed || "Inspect page"}`}
          onClick={clickTarget(() => selectRegion(i))} onKeyDown={activate(() => selectRegion(i))} />)}
      </svg>}
    </div></div>
    {comparison && <div className="photo-view-tools">
      <label className="photo-inline"><input type="checkbox" checked={showMatches} onChange={e => setShowMatches(e.target.checked)} />Show matching words too</label>
      <ImageZoom value={zoom} onChange={setZoom} label="Page zoom" />
    </div>}
    {contentDifferences.length > 0 && <p className="photo-note">Tap a marked area to review it. Zoom in for nearby readings.</p>}
    {selectedWord && <p className="photo-selected" role="status">{wordLabel(selectedWord)}: <strong>{selectedWord.text}</strong></p>}
    {comparison && (legend || <ul className="photo-legend" aria-label="Word counts">
      <li className="matched">OCR matches: {comparison.matchedCount}</li>
      {comparison.baselineMatchCount > 0 && <li>Matched by sealing-time reading and identical image: {comparison.baselineMatchCount}</li>}
      <li className="different">OCR differences: {comparison.differentCount}</li>
      <li className="uncertain">OCR uncertain: {comparison.uncertainCount}</li>
    </ul>)}
  </>;
}

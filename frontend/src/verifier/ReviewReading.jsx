import React, { useEffect, useId, useRef, useState } from "react";
import { changedCharacters, checksSealedData, findingBoxes, sealedPassage, reviewCounts, reviewTone, REVIEW_DECISIONS, ORIGINALITY_DECISIONS } from "./reviewFindings.js";
import { ImageZoom } from "./ImageZoom.jsx";

export function ReviewPanel({ page, items, index, decisions, contentCount, headingRef, onDecision, onEnlarge,
  autoAdvance, onAutoAdvanceChange, phaseLabel, previousLabel = "Previous reading", onPrevious, onNext, nextPage, onOverview, onSummary }) {
  const phaseId = useId();
  const item = items[index];
  const counts = reviewCounts(items, decisions);
  const more = index + 1 < items.length;
  return <div className="photo-differences" data-count={items.length} data-content-count={contentCount}>
    {item && <>
      <div className="review-progress"><h4 className="photo-finding-heading" ref={headingRef} tabIndex={-1} aria-live="polite" aria-describedby={phaseLabel ? phaseId : undefined}>
        Reading {index + 1} of {items.length}</h4><span>{counts.reviewed}/{counts.total} reviewed</span></div>
      {phaseLabel && <p id={phaseId} className="photo-note">{phaseLabel}</p>}
      <ol start={index + 1}><ReviewReading page={page} item={item} decision={decisions[item.id]}
        onDecision={onDecision} onEnlarge={onEnlarge} autoAdvance={autoAdvance} onAutoAdvanceChange={onAutoAdvanceChange} /></ol>
      <div className="photo-finding-controls" role="group" aria-label="Reading navigation">
        <div className="photo-finding-steps">
          <button type="button" aria-label={previousLabel} disabled={!onPrevious} onClick={onPrevious}>Previous</button>
          <button type="button" onClick={onNext}>{nextPage ? "Next page to review" : more ? "Next reading" : "Review summary"}</button>
        </div>
        <div className="review-secondary-actions">
          {onOverview && <button type="button" className="photo-overview-link" onClick={onOverview}>All page highlights</button>}
          {(more || nextPage) && <button type="button" className="photo-overview-link" onClick={onSummary}>Review summary</button>}
        </div>
      </div>
    </>}
  </div>;
}

export function ReviewReading({ page, item, decision, onDecision, onEnlarge, autoAdvance, onAutoAdvanceChange }) {
  const { difference: d } = item;
  const artwork = d.review === "artwork";
  const extra = !d.expected && Boolean(d.observed) && (!item.inspection || d.review === "sourceConsistent");
  const originality = artwork || extra || (item.marking && !d.navigationCaption);
  const inspectionNote = item.inspection && !item.marking && !artwork && !extra;
  const decisions = originality ? ORIGINALITY_DECISIONS : REVIEW_DECISIONS;
  let question = "Is there an actual difference in the text?";
  if (item.marking) question = d.navigationCaption
    ? "Is the wording in the photo different?"
    : "Does this look like part of the QRed marking?";
  else if (originality) question = "Does this look like part of the original document?";
  const parts = changedCharacters(d.expected, d.observed);
  const passage = item.layer ? { before: "", after: "" } : sealedPassage(d, page.page.content);
  return <li className={`review-reading ${decision || "pending"}`}>
    <DifferenceCrop page={page} difference={d} decision={decision} onEnlarge={onEnlarge}>
      <div className="review-sealed-text">
        {extra && <div className="review-wording"><strong>Possible extra text</strong>
          {!item.inspection && <p className="photo-note">No matching text in the seal. Logos and graphics can look like words.</p>}</div>}
        {item.marking && <div className="review-wording"><p className="review-reason">{item.reason}</p>
          {d.navigationCaption ? <><strong>Standard caption</strong>
            <span>Verify at qred.org</span>
            <p className="photo-note">Check each letter in the photo.</p></>
            : <p className="photo-note">Check the highlighted area around the code for extra words or marks.</p>}
        </div>}
        {item.fieldLabel && <p className="review-reason">{item.fieldLabel}</p>}
        {d.expected && (!item.inspection || item.showSignedText) && <div className="review-wording"><strong>{item.layer ? "Embedded PDF text" : page.barcodeOnly ? "Barcode value" : item.fieldLabel ? "Signed value" : "Sealed text:"}</strong>{" "}
          <span className="review-reference">{passage.before}<ChangedText parts={parts.expected} />{passage.after}</span></div>}
        {item.fieldLabel && d.observed && <div className="review-wording birth-observed"><strong>{item.layer ? "Visible page reading" : page.barcodeOnly ? "Front reading" : "Page reading"}</strong>
          <bdi><ChangedText parts={parts.observed} /></bdi></div>}
        {item.layer && !d.observed && d.expected && <p>No visible reading at this location.</p>}
        {d.review === "missingObservation" && <div className="review-wording"><strong>Reading recorded at sealing</strong>
          <span>{d.sourceReading}</span></div>}
        {item.inspection && !item.marking && !extra && <><p className="review-reason">{item.reason}</p>
            <p className="photo-note">{artwork ? "QRed is unsure about this area."
              : checksSealedData(item) ? item.notes[0]
              : <>{item.notes[0] && `${item.notes[0]} `}Count unexpected marks as differences, too.</>}</p>
        </>}
        {item.inspection && !d.expected && <details className="review-context"><summary>Sealed page text</summary>
          <p className="review-reference">{page.page.content}</p></details>}
        {item.notes.slice(inspectionNote ? 1 : 0).map((note, index) =>
          <p className="photo-note" key={index}>{note}</p>)}
        {d.review === "firstReading" && <p className="photo-note">The first reading found this wording in the same place. Check the original photo to resolve the disagreement.</p>}
        {d.context && !passage.before && !passage.after && d.context !== d.expected &&
          <p className="review-reference"><strong>Nearby sealed text:</strong> {d.context}</p>}
      </div>
    </DifferenceCrop>
    <fieldset className="review-decisions"><legend>{question}</legend>
      <div>{Object.entries(decisions).map(([value, label]) => <button type="button" key={value}
        className={`review-choice ${value}`} aria-pressed={decision === value}
        onClick={event => onDecision(decision === value ? undefined : value, event)}>{label}</button>)}</div>
    </fieldset>
    <span className="sr-only" role="status">{decision ? `Recorded: ${decisions[decision]}. Select again to clear.` : "No decision recorded."}</span>
    {onAutoAdvanceChange && <div className="review-options">
      <label className="review-auto-advance"><input type="checkbox" checked={autoAdvance}
        onChange={event => onAutoAdvanceChange(event.target.checked)} /><span>Automatically load next</span></label>
    </div>}
  </li>;
}

export function RecognitionDetails({ item, index, total }) {
  const { difference: d } = item;
  if (d.observed === undefined && !item.readings?.length && !d.sourceReading) return null;
  const parts = changedCharacters(d.expected, d.observed);
  return <details className="review-context review-machine-reading"><summary>Text recognition details</summary>
    <h4>Reading {index + 1} of {total}</h4>
    <p className="review-reason">{item.reason}</p>
    {d.expected && (!item.inspection || item.showSignedText) && <div className="review-wording"><strong>{item.layer ? "Embedded PDF text" : "Flagged sealed text:"}</strong>{" "}
      <ChangedText parts={parts.expected} /></div>}
    {d.observed !== undefined && <div className="review-wording"><strong>Photo reading:</strong>{" "}
      <ChangedText parts={parts.observed} empty="(not read — inspect for missing text)" /></div>}
    {item.readings?.length > 0 && <div className="review-rereads">{item.readings.map(reading =>
      <div key={reading.label}><strong>{reading.label}:</strong> {reading.text}</div>)}</div>}
    {d.sourceReading && !item.readings?.some(reading => reading.label === "Before sealing" && reading.text === d.sourceReading)
      && <p>Before sealing, OCR read this line as <strong>{d.sourceReading}</strong>.</p>}
  </details>;
}

function ChangedText({ parts, empty }) {
  return <span className="review-text">{parts.length ? parts.map((part, index) => part.changed
    ? <mark className="text-change" key={index}>{part.text}</mark> : <React.Fragment key={index}>{part.text}</React.Fragment>) : empty}</span>;
}

export function cropBounds(page, boxes, difference) {
  if (!boxes.length) return { left: 0, top: 0, width: page.width, height: page.height };
  // Use the full line for comparisons and local context for a standalone mark.
  const local = difference?.highlight || (difference?.observed && !difference.expected);
  const neighboring = local ? [] : [...(page.comparison?.words || []), ...(page.comparison?.originalComparison?.words || [])]
    .map(word => word.bbox).filter(box => box && boxes.some(selected =>
      Math.min(box.y1, selected.y1) - Math.max(box.y0, selected.y0)
        >= Math.min(box.y1 - box.y0, selected.y1 - selected.y0) * .5));
  const contextBoxes = [...boxes, ...neighboring];
  // Keep neighboring lines visible on double-spaced pages and high-resolution
  // photos. Fixed pixel padding becomes almost invisible as resolution grows.
  const heights = contextBoxes.map(box => box.y1 - box.y0).sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)];
  const horizontal = Math.max(page.width * (local ? .055 : .035), lineHeight * (difference?.highlight ? 3 : 2));
  const vertical = Math.max(page.height * .025, lineHeight * (difference?.highlight ? 2.5 : local ? 1.5 : 4));
  const left = Math.max(0, Math.min(...contextBoxes.map(box => box.x0)) - horizontal);
  const top = Math.max(0, Math.min(...contextBoxes.map(box => box.y0)) - vertical);
  const right = Math.min(page.width, Math.max(...contextBoxes.map(box => box.x1)) + horizontal);
  const bottom = Math.min(page.height, Math.max(...contextBoxes.map(box => box.y1)) + vertical);
  return { left, top,
    width: right - left, height: bottom - top };
}

function LocationMarks({ boxes, tone, halo = false }) {
  return boxes.map((box, index) => <g key={index}>
    {halo && <rect x={box.x0} y={box.y0} width={box.x1 - box.x0} height={box.y1 - box.y0} className="difference-location-halo" />}
    <rect x={box.x0} y={box.y0} width={box.x1 - box.x0} height={box.y1 - box.y0}
      className={`${halo ? "difference-location-mark" : "photo-word"} ${tone}`} />
  </g>);
}

export function DifferenceCrop({ page, difference, decision, onEnlarge, children }) {
  const boxes = findingBoxes(difference, page.comparison);
  const tone = reviewTone(decision, difference.highlight);
  const bounds = cropBounds(page, boxes, difference);
  if (!page.url) return children || null;
  if (!boxes.length) return <div className="review-no-location">{children}<p className="photo-note">{page.barcodeOnly
    ? "Couldn’t locate this field. Check the barcode value against the front of the card."
    : difference.highlight ? "Couldn’t locate this field. Check the signed value against the full page." : "No reliable photo location. Inspect the sealed wording and nearby text on the full page."}</p>
    {onEnlarge && <button type="button" onClick={event => onEnlarge("page", event.currentTarget)}>Inspect full page</button>}</div>;
  const wrap = (mode, label, image) => onEnlarge
    ? <button type="button" className="review-image-button" aria-label={label} onClick={event => onEnlarge(mode, event.currentTarget)}>{image}<span className="review-enlarge-mark" aria-hidden="true">+</span></button>
    : image;
  return <div className={`difference-visuals${children ? " with-reference" : ""}`}>
    <figure className="difference-location">{wrap("page", "Enlarge page location", <svg className="difference-thumbnail"
      viewBox={`0 0 ${page.width} ${page.height}`} role="img" aria-label="Page thumbnail showing text location">
      <image href={page.url} width={page.width} height={page.height} />
      <LocationMarks boxes={boxes} tone={tone} halo />
    </svg>)}<figcaption>On page</figcaption></figure>
    {children}
    <figure className="difference-detail">{wrap("detail", "Enlarge close-up", <svg className="difference-crop"
      viewBox={`${bounds.left} ${bounds.top} ${bounds.width} ${bounds.height}`} role="img" aria-label="Magnified photo difference">
      <image href={page.url} width={page.width} height={page.height} />
      <LocationMarks boxes={boxes} tone={tone} />
    </svg>)}<figcaption>Close-up</figcaption></figure>
  </div>;
}

export function ReadingViewer({ page, item, decision, initialMode, opener, onClose }) {
  const dialog = useRef(null), scroll = useRef(null), stage = useRef(null), titleId = useId();
  const [mode, setMode] = useState(initialMode), [zoom, setZoom] = useState(1), [highlight, setHighlight] = useState(true);
  const boxes = findingBoxes(item?.difference || {}, page.comparison);
  const bounds = mode === "detail" ? cropBounds(page, boxes, item?.difference) : { left: 0, top: 0, width: page.width, height: page.height };
  const tone = reviewTone(decision, item?.difference.highlight);
  useEffect(() => {
    const node = dialog.current, previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    node.showModal();
    return () => { node.close(); document.body.style.overflow = previousOverflow; opener?.focus({ preventScroll: true }); };
  }, [opener]);
  useEffect(() => {
    const viewport = scroll.current, image = stage.current;
    if (!viewport || !image) return;
    const x = boxes.length ? (Math.min(...boxes.map(b => b.x0)) + Math.max(...boxes.map(b => b.x1))) / 2 : page.width / 2;
    const y = boxes.length ? (Math.min(...boxes.map(b => b.y0)) + Math.max(...boxes.map(b => b.y1))) / 2 : page.height / 2;
    viewport.scrollLeft = (x - bounds.left) / bounds.width * image.clientWidth - viewport.clientWidth / 2;
    viewport.scrollTop = (y - bounds.top) / bounds.height * image.clientHeight - viewport.clientHeight / 2;
  }, [mode, zoom]);
  return <dialog ref={dialog} className="reading-viewer" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
    <div className="reading-viewer-header"><h3 id={titleId}>{mode === "page" ? "Page location" : "Enlarged close-up"}</h3>
      <button type="button" onClick={onClose} autoFocus>Back to review</button></div>
    <div className="reading-viewer-tools">
      {boxes.length > 0 && <button type="button" onClick={() => { setMode(mode === "page" ? "detail" : "page"); setZoom(1); }}>
        {mode === "page" ? "Show close-up" : "Show full page"}</button>}
      <ImageZoom value={zoom} onChange={setZoom} />
      {boxes.length > 0 && <label><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />Show highlight</label>}
    </div>
    <div ref={scroll} className="reading-viewer-scroll"><svg ref={stage} role="img" aria-label="Original photo for visual review"
      viewBox={`${bounds.left} ${bounds.top} ${bounds.width} ${bounds.height}`}
      style={{ width: zoom === 1 ? `min(100%, calc(60svh * ${bounds.width / bounds.height}))` : `${zoom * 100}%` }}>
      <image href={page.url} width={page.width} height={page.height} />
      {highlight && <LocationMarks boxes={boxes} tone={tone} halo />}
    </svg></div>
    <p className="photo-note">{item?.reason || "Inspect the whole page"} · {page.page.pdf ? `Page ${page.page.page_number}` : item?.fieldLabel || "Signed text"}</p>
  </dialog>;
}

import { useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "./AppIcon.jsx";
import { verifyQRedSeals } from "./qredVerifier.js";
import { EXAMPLE_DOCUMENT, EXAMPLE_PUBLIC_KEY, EXAMPLE_SEALS, getExampleWords } from "./exampleData.js";
import { comparePhotoText } from "./verifier/photoTextComparison.js";
import { createReviewItems } from "./verifier/reviewFindings.js";
import { ReadingViewer, ReviewReading } from "./verifier/ReviewReading.jsx";
import "./exampleWalkthrough.css";

const steps = ["Seal", "Compare", "Try it"];

export function ExampleWalkthrough({ onSeal, onCheck }) {
  const [step, setStep] = useState(0);
  const [changed, setChanged] = useState(false);
  const [decision, setDecision] = useState();
  const [viewer, setViewer] = useState(null);
  const [reference, setReference] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const heading = useRef(null), previousStep = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setError(false);
    // The sample has its own public key and never enters the user's document
    // collection. Authenticate the reference before showing any comparison.
    verifyQRedSeals(EXAMPLE_SEALS, EXAMPLE_PUBLIC_KEY).then(result => {
      if (result.status !== "VALID" || !result.signature_valid) throw new Error("Invalid example seal");
      if (!cancelled) setReference(result);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [attempt]);

  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "start" });
  }, [step]);

  const comparison = useMemo(() => reference
    ? comparePhotoText(reference.content, getExampleWords(changed), EXAMPLE_DOCUMENT) : null, [reference, changed]);
  const items = useMemo(() => createReviewItems(comparison), [comparison]);
  const copy = changed ? EXAMPLE_DOCUMENT.changed : EXAMPLE_DOCUMENT.original;
  const page = { page: reference, comparison, url: copy.url, width: EXAMPLE_DOCUMENT.width, height: EXAMPLE_DOCUMENT.height };

  function selectCopy(next) {
    setChanged(next);
    setDecision(undefined);
    setViewer(null);
  }

  function goToStep(next) {
    setViewer(null);
    setStep(next);
  }

  return <article className="qred-example">
    <h1>Try an example</h1>
    <p className="qred-example-label">Interactive example · fictional document</p>
    <ol className="qred-example-steps" aria-label="Example steps">
      {steps.map((label, index) => <li key={label} aria-current={step === index ? "step" : undefined}>
        <span aria-hidden="true">{index + 1}</span>{label}
      </li>)}
    </ol>

    <section className="qred-example-stage" aria-labelledby="qred-example-heading">
      <h2 id="qred-example-heading" ref={heading} tabIndex={-1}>
        {step === 0 ? "Meet a seal" : step === 1 ? "Compare the copy" : "Try your own document"}
      </h2>

      {step === 0 && <>
        <p>Seals carry a signed record of a document’s text.</p>
        <figure className="qred-example-illustration">
          <svg viewBox={`0 0 ${EXAMPLE_DOCUMENT.width} ${EXAMPLE_DOCUMENT.height}`}
            role="img" aria-label="Sample Harbor workshop booking, dated 12 June 2027, with its square seal outlined">
            <image href={EXAMPLE_DOCUMENT.original.url} width={EXAMPLE_DOCUMENT.width} height={EXAMPLE_DOCUMENT.height} />
            {EXAMPLE_DOCUMENT.sealBox && <rect className="qred-example-seal-outline"
              x={EXAMPLE_DOCUMENT.sealBox.x0} y={EXAMPLE_DOCUMENT.sealBox.y0}
              width={EXAMPLE_DOCUMENT.sealBox.x1 - EXAMPLE_DOCUMENT.sealBox.x0}
              height={EXAMPLE_DOCUMENT.sealBox.y1 - EXAMPLE_DOCUMENT.sealBox.y0} rx="8" />}
          </svg>
          <figcaption><span className="stamp-icon" aria-hidden="true">▣</span>
            <strong>This square is a seal.</strong>
            <span>Its record travels with the document, even when printed.</span>
          </figcaption>
        </figure>
        <p className="qred-example-caption">Illustrated sample. No camera or file needed.</p>
        {error ? <div className="qred-example-error" role="alert">
          <p>The example could not be opened.</p>
          <button type="button" className="qred-example-secondary" onClick={() => setAttempt(value => value + 1)}>Try again</button>
        </div> : <>
          {!reference && <p role="status">Opening example…</p>}
          <button type="button" className="qred-example-primary" disabled={!reference} onClick={() => goToStep(1)}>
            Compare a copy <span aria-hidden="true">›</span>
          </button>
        </>}
      </>}

      {step === 1 && reference && <>
        <p>Switch copies to see what happens when a date changes.</p>
        <div className="qred-example-copy-switch" role="group" aria-label="Choose an example copy">
          <button type="button" aria-pressed={!changed} onClick={() => selectCopy(false)}>Unchanged copy</button>
          <button type="button" aria-pressed={changed} onClick={() => selectCopy(true)}>Changed copy</button>
        </div>
        <div className={`qred-example-result ${items.length ? "needs-review" : "matches"}`} role="status" aria-live="polite" aria-atomic="true">
          <strong>{items.length ? "Review the changed date" : "Text matches the seal"}</strong>
          <span>{items.length ? "The copy says 17 June. The seal still records 12 June." : "Both the copy and the seal say 12 June 2027."}</span>
        </div>

        {items.length ? <div className="photo-check qred-example-review">
          <p className="qred-example-caption">Try the same review controls used for your documents.</p>
          <p className="sr-only">The sample copy says 17 June 2027. The sealed text says 12 June 2027.</p>
          <div className="photo-differences"><ol>
            <ReviewReading page={page} item={items[0]} decision={decision} onDecision={setDecision}
              onEnlarge={(mode, opener) => setViewer({ mode, opener })} />
          </ol></div>
          {decision && <p className="qred-example-feedback" role="status">
            {decision === "differs" ? "You spotted it: the date on this copy has changed. The seal’s recorded text has stayed the same."
              : decision === "matches" ? "Look at the day: this copy says 17, while the seal records 12. You can change your choice."
                : "You can enlarge the close-up to inspect the date. In a real check, use a clearer photo if you need one."}
          </p>}
        </div> : <figure className="qred-example-matching-copy">
          <img src={copy.url} width={EXAMPLE_DOCUMENT.width} height={EXAMPLE_DOCUMENT.height}
            alt="Unchanged sample booking confirmation dated 12 June 2027" />
          <figcaption><strong>The date agrees.</strong><span>A changed date will need a closer look.</span></figcaption>
        </figure>}

        <p className="qred-example-caption">This example uses an illustrated page. Real photos can be misread, so QRed may ask you to review marked text.</p>
        <div className="qred-example-actions">
          <button type="button" className="qred-example-primary" onClick={() => goToStep(2)}>Try your own document</button>
          <button type="button" className="qred-example-secondary" onClick={() => goToStep(0)}><AppIcon name="back" />Back to seal</button>
        </div>
      </>}

      {step === 2 && <>
        <p>Add seals before sharing a PDF, or check a document that already has them.</p>
        <div className="qred-example-actions">
          <button type="button" className="qred-example-primary" onClick={onSeal}><span className="stamp-icon" aria-hidden="true">▣</span>Seal my PDF</button>
          <button type="button" className="qred-example-secondary" onClick={onCheck}><AppIcon name="camera" />Check my document</button>
        </div>
        <p className="qred-example-caption">A matching check compares text with its seal. It does not establish whether the document’s claims are true.</p>
        <button type="button" className="qred-example-back" onClick={() => goToStep(1)}><AppIcon name="back" />Back to comparison</button>
      </>}
    </section>
    {viewer && <div className="photo-check qred-example-viewer"><ReadingViewer page={page} item={items[0]} decision={decision}
      initialMode={viewer.mode} opener={viewer.opener} onClose={() => setViewer(null)} /></div>}
  </article>;
}

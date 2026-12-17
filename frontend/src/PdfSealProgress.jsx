import { useEffect, useRef } from "react";

function progressLabel(progress) {
  const { stage, pageNumber, pageCount } = progress || {};
  const page = Number.isInteger(pageNumber) && Number.isInteger(pageCount)
    ? `page ${pageNumber} of ${pageCount}` : null;
  switch (stage) {
    case "account-setup": return "Checking sign-in availability…";
    case "authorizing": return "Preparing sign-in links…";
    case "reading": return page ? `Reading ${page}…` : "Reading the PDF…";
    case "recognizing": return page ? `Recognizing text on ${page}…` : "Recognizing text…";
    case "rechecking": return page ? `Rechecking text on ${page}…` : "Rechecking text…";
    case "encoding": return page ? `Preparing seal data for ${page}…` : "Preparing seal data…";
    case "wallet-document": return "Approve signature 1 of 2 in your wallet for all document pages.";
    case "wallet-file": return "Approve signature 2 of 2 in your wallet for the finished PDF.";
    case "signing": return "Creating document seals…";
    case "placing": return page ? `Adding seals to ${page}…` : "Adding seals to the PDF…";
    case "checking": return page ? `Checking seals on ${page}…` : "Checking seal readability…";
    case "saving": return "Preparing sealed PDF…";
    default: return "Preparing the PDF…";
  }
}

export function PdfSealProgress({ progress, preparing = false, authenticating = false,
  providerLabel, message, cancelling = false, active = true, onCancel,
  onCheckSignIn, checkingAccount = false }) {
  const panel = useRef(null);
  useEffect(() => {
    // Show newly started work, including when returning to the retained view.
    // Page/stage updates must not keep moving the user's scroll position.
    if (active) {
      if (!preparing) panel.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
    }
  }, [active, preparing]);

  const title = cancelling ? "Cancelling sealing"
    : authenticating ? `Waiting for ${providerLabel} sign-in`
      : preparing ? "Preparing PDF" : "Sealing PDF";
  const detail = cancelling ? "Stopping after the current step…"
    : authenticating ? message || "Complete sign-in in the provider window, then return here."
      : progressLabel(progress);

  return <section ref={panel} className="seal-progress-panel" tabIndex={-1}
    data-sealing-active={preparing ? undefined : ""}
    aria-labelledby="pdf-sealing-progress-heading">
    <div role="status" aria-label="PDF sealing progress" aria-atomic="true">
      <h3 id="pdf-sealing-progress-heading">{title}</h3>
      <p className="seal-progress-detail">{detail}</p>
    </div>
    <progress aria-label="PDF sealing progress" />
    <p className="seal-progress-hint">{preparing
      ? "Preparing this PDF on your device for account sign-in."
      : cancelling ? "The unfinished PDF will not be downloaded."
        : "Keep this tab open until your sealed PDF is ready."}</p>
    {!preparing && <div className="seal-progress-actions">
      {authenticating && <button type="button" className="seal-secondary-action"
        onClick={onCheckSignIn} disabled={checkingAccount || cancelling}>
        {checkingAccount ? "Checking sign-in..." : "Check sign-in status"}
      </button>}
      <button type="button" className="seal-secondary-action" onClick={onCancel} disabled={cancelling}>
        Cancel sealing
      </button>
    </div>}
  </section>;
}

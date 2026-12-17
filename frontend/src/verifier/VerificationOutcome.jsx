import "./verificationOutcome.css";

const COPY = {
  exact: {
    title: "Exact PDF verified",
    message: "The opened PDF matches its sealed file. The whole file and its signed page records are authenticated without text recognition.",
  },
  reviewed: {
    title: "Document check complete",
    message: "All collected seals are authenticated. Your completed review recorded no discrepancies or unclear readings.",
  },
  concerns: {
    title: "Review complete — concerns recorded",
    message: "The collected seals are authenticated, but your review recorded discrepancies or uncertain readings.",
  },
  incomplete: {
    title: "More checks needed",
    message: "Some pages or readings still need checking. This is not an all-clear result.",
  },
  unauthenticated: {
    title: "Seal not authenticated",
    message: "At least one seal could not be authenticated. Check the seal and, when needed, obtain the issuer's public key.",
  },
};

const SYMBOLS = {
  exact: "M5 12l4 4 10-10",
  reviewed: "M5 12l4 4 10-10",
  concerns: "M12 5v9 M12 18v1",
  incomplete: "M6 12h12",
  unauthenticated: "M6 6l12 12 M18 6L6 18",
};

// A visually distinctive completion, never a claim that the printed page was
// exhaustively checked. Only exact-file verification authenticates every byte.
export function VerificationOutcome({
  kind, signerConcern = false, wallet = false, externalKey = false, savedKey = false, pagesAuthenticated = 0, pagesExpected = 0, attentionCount = 0,
}) {
  const copy = COPY[kind] || COPY.incomplete;
  const exact = kind === "exact";
  const caution = (signerConcern || wallet || externalKey || savedKey) && (exact || kind === "reviewed");
  const appearance = caution ? "concerns" : kind;
  const Heading = exact ? "h3" : "h4";
  const pageCount = pagesExpected > pagesAuthenticated
    ? pagesAuthenticated + " / " + pagesExpected : String(pagesAuthenticated);

  return <section className={"qred-outcome qred-outcome--" + appearance} data-outcome={kind} aria-label="Verification outcome">
    <div className="qred-outcome-mark" aria-hidden="true">
      {/* Inline the existing QRed mark: the offline standalone verifier must not fetch an image. */}
      <svg className="qred-outcome-logo" width="80" height="80" viewBox="0 0 64 64" focusable="false">
        <g transform="rotate(-8 32 32)">
          <path fill="#fff" d="M6 6h52v52H6z" />
          <path fill="#1e4cbd" fillRule="evenodd" d="M8 8h48v48H8z M13 13h38v38H13z" />
          <path fill="#1e4cbd" d="M18 18h28v28H18z" />
        </g>
      </svg>
      <span className="qred-outcome-symbol">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"
          strokeLinecap="round" strokeLinejoin="round" focusable="false">
          <path d={SYMBOLS[appearance] || SYMBOLS.incomplete} />
        </svg>
      </span>
    </div>
    <div className="qred-outcome-copy">
      <p className="qred-outcome-eyebrow">QRed document check</p>
      <Heading className="qred-outcome-title">{caution && !exact ? "Page review complete" : copy.title}</Heading>
      <p className="qred-outcome-message" role={kind === "unauthenticated" ? "alert" : "status"}>
        {signerConcern && <strong>Check the signer’s email. </strong>}
        {wallet && <strong>Check the full wallet address with the issuer. </strong>}
        {externalKey && <strong>Confirm who controls the online key. </strong>}
        {savedKey && <strong>Confirm who controls the remembered key. </strong>}{copy.message}
      </p>
    </div>
    {!exact && <dl className="qred-outcome-metrics">
      <div><dt>Seal-authenticated pages</dt><dd>{pageCount}</dd></div>
      <div><dt>{signerConcern ? "Different, unclear or undecided readings" : "Concerns or undecided readings"}</dt><dd>{attentionCount}</dd></div>
    </dl>}
    <p className="qred-outcome-caveat">{exact
      ? "This result applies only to this PDF. A printout, photograph, or other file needs its own check."
      : "Text recognition can miss markings, pictures, and handwriting. Inspect the whole printed page too."}</p>
  </section>;
}

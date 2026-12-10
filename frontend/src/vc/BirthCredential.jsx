import { useEffect, useRef, useState } from "react";
import { reviewCounts, REVIEW_DECISIONS } from "../verifier/reviewFindings.js";
import BirthDateCheck from "./BirthDateCheck.jsx";
import "./birthCredential.css";

const errors = {
  unavailable: "The credential checker could not load. Prepare offline checking while connected and try again.",
  unsupported: "This QR code is damaged or uses an unsupported credential format.",
  invalid: "Signature check failed. Do not rely on this credential.",
};

function FieldReview({ fields, frame }) {
  const [decisions, setDecisions] = useState({});
  const counts = reviewCounts(fields, decisions);
  const date = fields.find(field => field.id === "birthDate")?.value;
  return <>
    <h3>Compare the printed certificate</h3>
    <p>Check each QR value against the paper. The signature covers the credential only. Other text and the page layout are unchecked.</p>
    {date && <BirthDateCheck frame={frame} date={date} />}
    {fields.map(({ id, label, value }) => <fieldset className="review-decisions" key={id}>
      <legend>{label} <bdi>{value}</bdi></legend>
      <div>{Object.entries(REVIEW_DECISIONS).map(([choice, title]) => <button type="button" key={choice}
        className={`review-choice ${choice}`} aria-pressed={decisions[id] === choice}
        onClick={() => setDecisions(previous => ({ ...previous, [id]: previous[id] === choice ? undefined : choice }))}>
        {title}
      </button>)}</div>
    </fieldset>)}
    <p role="status">Your comparison · {counts.reviewed} of {counts.total} fields reviewed · {counts.differs} different · {counts.unsure} uncertain</p>
  </>;
}

export function BirthCredential({ credential: { state, result, frame }, active }) {
  const heading = useRef(null);
  useEffect(() => {
    if (active && state !== "checking") {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [active, state]);

  return <section className="photo-check birth-credential" aria-label="W3C credential check">
    <h2 ref={heading} tabIndex={-1}>{state === "signed" ? "Birth certificate credential" : "W3C credential check"}</h2>
    {state === "checking" && <p role="status">Checking the QR signature on this device…</p>}
    {errors[state] && <p role="alert">{errors[state]}</p>}
    {state === "signed" && <>
      <p role="status" className="photo-summary">{result.issuerTrusted ? "Issuer recognized" : "Issuer authority unconfirmed"}</p>
      <p>Signature matches the key in this QR code.</p>
      <p>Claimed issuer <bdi>{result.issuer}</bdi></p>
      {!result.issuerTrusted && <p>QRed cannot confirm that this key belongs to an authorized birth certificate issuer.</p>}
      {result.notYetValid && <p role="alert">Credential or signature is dated in the future.</p>}
      {result.expired && <p role="alert">This credential has expired.</p>}
      <p>Revocation status unavailable</p>
      <details><summary>Signing key</summary><code>{result.keyId}</code></details>
      <FieldReview fields={result.fields} frame={frame} />
    </>}
  </section>;
}

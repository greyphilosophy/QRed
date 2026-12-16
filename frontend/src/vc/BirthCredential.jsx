import { useEffect, useRef, useState } from "react";
import { CredentialPaperComparison } from "../mdoc/MdocPaperComparison.jsx";
import { matchLabelledFields } from "../verifier/credentialFieldMatch.js";
import { CredentialPageReview } from "../verifier/CredentialPageReview.jsx";
import { PrintedLicenseStatus } from "./PrintedLicenseStatus.jsx";
import { IssuerStatus } from "./IssuerStatus.jsx";
import "./birthCredential.css";

const errors = {
  unavailable: "The credential checker could not load. Prepare offline checking while connected and try again.",
  unsupported: "This barcode is damaged or uses an unsupported credential format.",
  "missing-signature": "Required California DMV signature missing. Do not rely on this card.",
  "unmatched-key": "Signature does not match the saved barcode key. The data may have changed or the card may use a different key. Check with the issuer.",
  "revoked-signer": "Barcode signer certificate revoked. Do not rely on this card.",
  invalid: "Signature check failed. Do not rely on this credential.",
};

export function BirthCredential({ credential, active, onFinish }) {
  const { state, result, frame, onKeys, barcodeFields } = credential;
  const heading = useRef(null);
  const license = result?.credentialType === "AamvaDriversLicenseScannableInformation";
  const printed = result?.printed || state === "unmatched-key" || state === "revoked-signer";
  const title = printed ? "Driver’s license or ID barcode"
    : state === "no-credential" ? "License barcode read"
    : state !== "signed" || result?.generic ? "W3C credential check"
      : license ? "Driver’s license credential" : "Birth certificate credential";
  useEffect(() => {
    if (active && state !== "checking") {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: "start" });
    }
  }, [active, state]);

  return <section className="photo-check birth-credential" aria-label="W3C credential check">
    <h2 ref={heading} tabIndex={-1}>{title}</h2>
    {state === "checking" && <p role="status">Checking the barcode signature on this device…</p>}
    {state === "no-credential" && <>
      <p role="status">No supported digital signature was found. QRed can’t verify who issued this license.</p>
      {barcodeFields?.length
        ? <LicenseComparison fields={barcodeFields} barcodeOnly active={active} onFinish={onFinish} />
        : <p>No supported fields are available to compare with the front.</p>}
    </>}
    {errors[state] && <p role="alert">{errors[state]}</p>}
    {result?.printed ? <PrintedLicenseStatus key={credential.id} credential={credential} active={active} />
      : (state === "signed" || state === "missing-key") && <IssuerStatus result={result} onKeys={active ? onKeys : undefined} />}
    {state === "signed" && license && <LicenseReview result={result} frame={frame} active={active} onFinish={onFinish} />}
    {state === "signed" && !license && <>
      {result.generic
        ? <p>The signature covers the text fields shown for review. Check their labels against the paper.</p>
        : <p>The signature covers all {result.fields.length} birth certificate fields shown for review.</p>}
      <CredentialPageReview fields={result.fields} matchFields={result.generic ? matchLabelledFields : undefined}
        frame={frame} active={active} onFinish={onFinish} />
    </>}
  </section>;
}

function LicenseComparison({ frame = null, ...props }) {
  const [page, setPage] = useState({ paper: frame, revision: 0 });
  return <CredentialPaperComparison {...props} paper={page.paper} paperRevision={page.revision}
    onPaper={paper => setPage(previous => ({ paper, revision: previous.revision + 1 }))} />;
}

function LicenseReview({ result: { fields, unsigned, review, issuerTrusted }, frame, active, onFinish }) {
  return <>
    <h3>Signature coverage</h3>
    <p>{fields.length} of {fields.length + unsigned.length} license fields are signed.</p>
    <dl className="birth-fields">{fields.map(({ id, label, value }) =>
      <div key={id}><dt>{label} ({id}) · Signed</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
    {!!unsigned.length && <details className="birth-fields"><summary>Outside signature coverage ({unsigned.length})</summary>
      <dl>{unsigned.map(({ id, label, value }) => <div key={id}><dt>{label} ({id})</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
    </details>}
    {!!(review ?? fields).length && <><p>For a two-sided card, choose or photograph the front to compare the signed fields.</p>
      <LicenseComparison fields={review ?? fields} licenseFront={!!review} frame={frame}
        coverage={review && <p className="photo-note">Only signed front fields are compared.
          {!issuerTrusted && " Issuer authority unconfirmed."} Check the photo, expiration and license status separately.</p>}
        active={active} onFinish={onFinish} /></>}
  </>;
}

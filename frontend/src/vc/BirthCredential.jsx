import { useEffect, useRef } from "react";
import { BirthPageReview } from "./BirthPageReview.jsx";
import "./birthCredential.css";

const errors = {
  unavailable: "The credential checker could not load. Prepare offline checking while connected and try again.",
  unsupported: "This QR code is damaged or uses an unsupported credential format.",
  invalid: "Signature check failed. Do not rely on this credential.",
};

export function BirthCredential({ credential: { state, result, frame }, active, onFinish }) {
  const heading = useRef(null);
  useEffect(() => {
    if (active && state !== "checking") {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: "start" });
    }
  }, [active, state]);

  return <section className="photo-check birth-credential" aria-label="W3C credential check">
    <h2 ref={heading} tabIndex={-1}>{state === "signed" ? "Birth certificate credential" : "W3C credential check"}</h2>
    {state === "checking" && <p role="status">Checking the QR signature on this device…</p>}
    {errors[state] && <p role="alert">{errors[state]}</p>}
    {state === "signed" && <>
      <div className="birth-issuer" data-recognized={result.issuerTrusted === true}>
        <strong role="status">{result.issuerTrusted ? "Issuer recognized" : "Issuer authority unconfirmed"}</strong>
        <p>Claimed issuer <bdi>{result.issuer}</bdi></p>
        <p>Signature matches the key in this QR code.</p>
        {!result.issuerTrusted && <p>QRed can’t confirm that this key belongs to an authorized issuer.</p>}
        <p>Revocation status unavailable</p>
        <details><summary>Signing key</summary><code>{result.keyId}</code></details>
      </div>
      {result.notYetValid && <p role="alert">Credential or signature is dated in the future.</p>}
      {result.expired && <p role="alert">This credential has expired.</p>}
      <BirthPageReview fields={result.fields} frame={frame} active={active} onFinish={onFinish} />
    </>}
  </section>;
}

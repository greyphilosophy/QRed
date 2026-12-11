import { useEffect, useRef } from "react";
import { CredentialPageReview } from "../verifier/CredentialPageReview.jsx";
import { IssuerStatus } from "./IssuerStatus.jsx";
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
    {(state === "signed" || state === "missing-key") && <IssuerStatus result={result} />}
    {state === "signed" && <CredentialPageReview fields={result.fields} frame={frame} active={active} onFinish={onFinish} />}
  </section>;
}

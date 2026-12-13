import { useEffect, useRef } from "react";
import { MAX_MDOC_BYTES } from "./verify.js";
import { MdocPaperComparison } from "./MdocPaperComparison.jsx";
import { MobileTrustInfo } from "./MobileTrustInfo.jsx";
import "./mdoc.css";

const messages = {
  "too-large": `Choose an mdoc file no larger than ${MAX_MDOC_BYTES / 1024 / 1024} MiB.`,
  cancelled: "The wallet request ended without a credential.",
  validity: "The credential is outside its validity period.",
  device: "The wallet could not prove possession of the device key for this request.",
  signature: "The issuer signature did not verify.",
  digest: "A disclosed field does not match the issuer’s signed digest.",
  failed: "QRed could not verify this mdoc. It may be damaged or use an unsupported format.",
};

const revocationDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});

function SignerRevocation({ list }) {
  if (!list) return <p>Signer certificate revocation and individual credential status were not checked.</p>;
  const { status, issuer, source, thisUpdate, nextUpdate } = list;
  return <>
    {status === "revoked" ? <p role="alert"><strong>Signer certificate revoked.</strong> Do not rely on this document.</p>
      : status === "unlisted" ? <p>The signer certificate was not on the saved revocation list.</p>
        : <p role="status">{status === "future" ? "The list is dated in the future. Check the device clock."
          : "The saved revocation list is out of date. Update QRed and check again."} Signer certificate status is unknown.</p>}
    <p className="verification-note">
      <strong><bdi>{issuer}</bdi> · Offline revocation list</strong><br />
      Published <time dateTime={thisUpdate}>{revocationDate.format(new Date(thisUpdate))} UTC</time><br />
      Next update due <time dateTime={nextUpdate}>{revocationDate.format(new Date(nextUpdate))} UTC</time><br />
      <bdi>{source}</bdi>
    </p>
    <p>Individual credential status was not checked.</p>
  </>;
}

export function MdocResult({ check, active, onPaper, onFinish }) {
  const heading = useRef(null);
  const { state, result, fromWallet, checkedAt } = check;
  useEffect(() => {
    if (active && state !== "checking") {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [active, result, state]);

  return <section className="photo-check mdoc-result" aria-label="ISO mdoc check">
    <h2 tabIndex={-1} ref={heading}>{state === "verified" ? "Issuer signature verified" : "ISO mdoc check"}</h2>
    {state === "checking" && <p role="status">{fromWallet ? "Requesting age 18+ from your wallet…" : "Checking the signed file on this device…"}</p>}
    {messages[state] && <p role={state === "cancelled" ? "status" : "alert"}>{messages[state]}</p>}
    {state === "revoked" && <SignerRevocation list={check.revocation} />}
    {result && <>
      {fromWallet && <p><strong>Age 18 or older</strong> · {result.fields[0].typedValue ? "Yes" : "No"}</p>}
      <p>The disclosed fields match the issuer’s signed digests for <bdi>{result.docType}</bdi>.</p>
      <p><strong>{result.issuerTrusted ? "Recognized issuer" : "Issuer authority unknown"}</strong><br />
        {result.issuerTrusted ? <>This installation trusts <bdi>{result.issuerName}</bdi> for this document type and the disclosed namespaces.</>
          : "This installation could not establish an authorized issuer for these fields."}</p>
      {state === "verified" && result.issuerTrusted && result.issuerSource &&
        <MobileTrustInfo provider={result.issuerSource.provider} release={result.issuerSource} />}
      <SignerRevocation list={result.revocation} />
      <p>{fromWallet ? "The wallet proved possession of the device key for this request."
        : "Holder binding was not checked. A saved file can be copied."}</p>
      <details><summary>Disclosed fields</summary>
        <dl>{result.fields.map(({ namespace, identifier, value }) =>
          <div key={JSON.stringify([namespace, identifier])}>
            <dt><bdi>{identifier}</bdi> <small>(<bdi>{namespace}</bdi>)</small></dt>
            <dd><bdi>{value}</bdi></dd>
          </div>)}</dl>
      </details>
      <p className="verification-note">Checked <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString()}</time>.
        {" "}Credential validity: <time dateTime={result.validFrom}>{new Date(result.validFrom).toLocaleString()}</time>
        {" to "}<time dateTime={result.validUntil}>{new Date(result.validUntil).toLocaleString()}</time>.</p>
      <MdocPaperComparison check={check} active={active} onPaper={onPaper} onFinish={onFinish} />
    </>}
  </section>;
}

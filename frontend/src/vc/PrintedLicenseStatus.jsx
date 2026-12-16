import { recoverySource } from "./barcodeKeys.js";
import { useEffect, useState } from "react";

function CertificateCheck({ iin, onCertificates, busy, error }) {
  return <div className="birth-issuer" data-recognized="false">
    <strong role="status">AAMVA signature unchecked</strong>
    <p>No matching barcode signer certificate for issuer number {iin}. The barcode does not include its signing certificate.</p>
    <p>For a local check, select the issuer’s public IACA root and barcode signer certificates together.
      Use two DER or PEM files, up to 24 KiB each. Never select private keys.
      This check does not save certificates or establish who owns the root.</p>
    <label>Check with two public certificates
      <input type="file" accept=".der,.crt,.cer,.pem" multiple disabled={busy || !onCertificates}
        onChange={event => {
          const files = Array.from(event.target.files);
          event.target.value = "";
          if (files.length) void onCertificates(files);
        }} />
    </label>
    {busy && <p role="status">Checking certificates and signature on this device…</p>}
    {error && <p role="alert">Certificate or signature check failed. Check both files and their dates. Do not rely on this card.</p>}
  </div>;
}

export function PrintedLicenseStatus({ credential, active }) {
  const { result, busy, error, onCertificates } = credential;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!result.until) return;
    const refresh = () => setNow(Date.now());
    const interval = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [result.until]);
  if (result.proofValid === null) return <CertificateCheck iin={result.iin} busy={busy} error={error}
    onCertificates={active && onCertificates} />;
  const confirmed = result.issuerTrusted && now < result.until;
  return <div className="birth-issuer" data-recognized={confirmed}>
    <strong role="status">{confirmed ? "Issuer recognized" : "Issuer authority unconfirmed"}</strong>
    {result.printed === "recovered" ? <p>Signature matches the independently recovered {result.issuer} barcode key.
      QRed has no DMV confirmation of this key.</p> : <>
      <p>AAMVA signature matches a {result.region} barcode signer certificate.
        {result.supplied ? " You supplied the root and signer. QRed has not independently verified this root."
          : <> The configured issuer is <bdi>{result.issuer}</bdi>.</>}</p>
      {now >= result.until && <p role="alert">Certificate validity has ended. Check the card again.</p>}
      <p>{result.checkedAt ? "Signer certificate absent from the revocation list dated " +
        new Date(result.checkedAt).toLocaleString() + "." : "Signer certificate revocation status unavailable."}</p>
    </>}
    <p>Individual license revocation status unavailable. Check the expiration date and photo separately.
      A copied barcode can still pass.</p>
    <details><summary>Signature evidence</summary>
      {result.printed === "recovered" && <p>Source · Ryan Fahey, Keys Not Included<br />
        <bdi>{recoverySource}</bdi></p>}
      <p>{result.printed === "recovered" ? "Public key" : "Signer certificate"} SHA-256 · <code>{result.keyId}</code></p>
      {result.rootDigest && <p>Root certificate SHA-256 · <code>{result.rootDigest}</code></p>}
    </details>
  </div>;
}

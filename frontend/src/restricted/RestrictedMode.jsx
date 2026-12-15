import { Evidence } from "./Evidence.jsx";
import { locked, restricted, verificationOnly } from "./profile.js";
import { pins } from "./assets.js";

export function RestrictedMode() {
  return <details className="qred-crypto-mode" open={restricted}>
    <summary>Restricted cryptography</summary>
    {restricted ? <>
      <p>Go Cryptographic Module {pins.version} · Ed25519 and SHA-256 startup checks passed.</p>
      {verificationOnly ? <p>Verify Ed25519 QRed seals and PDF receipts offline. QRed checks each service indicator. Signing, private keys, account sign-in and ML-DSA are disabled. The module certificate has operating conditions. QRed has no FIPS validation.</p> : <>
        <p>QRed checks the service indicator after each operation. The module's certificate covers specific operating conditions. This session cannot establish device eligibility, entropy quality or key origin. QRed has no FIPS validation.</p>
        <p>Verify local and account Ed25519 seals offline. Sign with a local key. Account sign-in and issuance are disabled. Use fictional documents and disposable keys for testing. Saved private keys are unencrypted.</p>
      </>}
      <Evidence />
      <p>WebAssembly file SHA-256<br /><code>{pins.wasm.sha256}</code></p>
      <a href="https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5247" target="_blank" rel="noopener noreferrer">NIST certificate 5247</a>
      {" · "}<a href="/GO-NOTICES.txt" target="_blank" rel="noopener noreferrer">Go notices</a>
    </> : <p>Choose verification only to check existing Ed25519 seals and PDF receipts with the Go module. The restricted session also lets you test local signing with disposable keys. Both disable account sealing, ML-DSA, other credentials and online lookup. QRed has no FIPS validation.</p>}
    {!locked && <><p>Switching reloads this tab and clears work in progress. Finish and save your work first.</p>
      {!restricted && <a className="qred-secondary-action" href={location.pathname + "?crypto=verify#/"}>Start verification only</a>}
      <a className="qred-secondary-action" href={location.pathname + (restricted ? "#/" : "?crypto=restricted#/")}>
        {restricted ? "Return to standard QRed" : "Start restricted session"}
      </a></>}
  </details>;
}

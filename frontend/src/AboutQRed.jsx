import { MobileTrustInfo } from "./mdoc/MobileTrustInfo.jsx";
import { trustRelease } from "./mdoc/mobileTrustData.js";

export function AboutQRed({ onPrepareOffline }) {
  return <article className="qred-about-content">
    <h1>What is QRed?</h1>
    <p className="qred-intro">QRed helps you spot changes to a document’s text—even after it’s printed.</p>
    <section>
      <h2>A record that travels with the document</h2>
      <p>Before sharing a PDF, the sender uses QRed to add square QR codes. These codes carry a record of the document’s text and information that lets QRed check whether that record has been altered. We call these codes <strong>seals</strong>.</p>
    </section>
    <section>
      <h2>Something to compare a copy against</h2>
      <p>Anyone who receives a document with these codes can use QRed to compare its text with the recorded version. This can help reveal a changed date, name, or amount.</p>
    </section>
    <div className="qred-about-details">
      <details><summary>Understanding the result</summary>
        <p>An exact sealed PDF result means the file matches the version issued with a trusted signing key. No text review is needed for that file.</p>
        <p>QRed may ask you to review differences because reading text from a photograph is not always accurate.</p>
        <p>A successful check does not prove that the document’s claims are true. Comparing a photograph or a changed file cannot guarantee that every visible detail is unchanged.</p>
      </details>
      <details><summary>What happens to my files?</summary>
        <p>Your PDF and scan photos are processed on your device. Creating seals with an online account sends your account details, fingerprints of the pages and finished file, file length, and page counts to QRed. The PDF itself stays on your device.</p>
        <p>If you approve an online key lookup, the displayed site can see the issuer identifier, your IP address and the time of the request. Confirm the identifier independently before you trust a signature.</p>
      </details>
      <details><summary>Can I use it offline?</summary>
        <p>You can check documents offline with the required resources and public keys already available. Online key lookup and account sealing require an internet connection.</p>
        <button type="button" className="qred-secondary-action" onClick={onPrepareOffline}>Prepare for offline checking</button>
      </details>
      <details><summary>Offline issuer list for mobile licenses</summary>
        <MobileTrustInfo provider="Universal Verify" release={trustRelease} />
        <p>QRed uses selected authorities in this list for supported US mobile driver’s licenses. Checks run on your device without contacting the publisher. The links below show the latest published files, which may differ from your offline copy.</p>
        <div className="qred-policy-links">
          <nav aria-label="Mobile license issuer list">
            <a href="/registry/universal-verify/trust-list.json" target="_blank" rel="noopener noreferrer">Issuer list (JSON)</a>
            <a href="/registry/universal-verify/release.json" target="_blank" rel="noopener noreferrer">Release and digest</a>
            <a href="/registry/universal-verify/LICENSE.txt" target="_blank" rel="noopener noreferrer">License</a>
            <a href="https://github.com/universal-verify/trust-list" target="_blank" rel="noopener noreferrer">Publisher on GitHub</a>
          </nav>
        </div>
      </details>
    </div>
    <footer className="qred-policy-links" aria-label="QRed policies and project documentation">
      <nav aria-label="Policies and security information">
        <a href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy</a>
        <a href="/data-deletion.html" target="_blank" rel="noopener noreferrer">Data deletion</a>
        <a href="/terms.html" target="_blank" rel="noopener noreferrer">Terms</a>
        <a href="/security.html" target="_blank" rel="noopener noreferrer">Security &amp; architecture</a>
      </nav>
    </footer>
  </article>;
}

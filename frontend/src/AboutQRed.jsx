import { PrintedKeyCheck } from "./vc/PrintedKeyCheck.jsx";
import { CheqdSources } from "./external/CheqdSources.jsx";
import { RestrictedMode } from "./restricted/RestrictedMode.jsx";
import { restricted } from "./restricted/profile.js";
import { RememberedKeys } from "./personal/RememberedKeys.jsx";
import { OfflineSources } from "./registry/OfflineSources.jsx";

export function AboutQRed({ active, onPrepareOffline, onRequestWallet, hasCheck }) {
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
      {restricted && <RestrictedMode />}
      <CheqdSources />
      {active && !restricted && <PrintedKeyCheck />}
      <details><summary>Understanding the result</summary>
        <p>An exact sealed PDF result means the file matches the signed version. Confirm the signing key, account or full wallet address independently. No text review is needed for that file.</p>
        <p>QRed may ask you to review differences because reading text from a photograph is not always accurate.</p>
        <p>A successful check does not prove that the document’s claims are true. Comparing a photograph or a changed file cannot guarantee that every visible detail is unchanged.</p>
      </details>
      <details><summary>What happens to my files?</summary>
        <p>Your PDF, scan photos and SMART Health Cards stay on your device. To keep page fingerprints there too, choose <strong>Private key (offline)</strong> before selecting a PDF.</p>
        <p>When account signing is available, preparing sign-in links sends page fingerprints to QRed before you choose a provider. Signing in shares account details with QRed. Finishing an account seal also sends the finished file’s fingerprint, length and page counts.</p>
        <p>Choose <strong>Sign with wallet</strong> before opening your PDF to skip account preparation. Your wallet receives fingerprints, time, page counts and file size. The address and chain ID in each seal can link documents to each other and to public transactions. Recipients can verify offline without a wallet.</p>
        <p>Only save a signing key on a device you trust. Anyone sharing this browser profile can see your labels. Finish &amp; clear leaves saved keys in place.</p>
        <p>If you approve an online key lookup, the displayed site can see the issuer identifier, your IP address and the time of the request. Confirm the identifier independently before you trust a signature.</p>
      </details>
      <details><summary>Can I use it offline?</summary>
        <p>You can check documents offline with the required resources and public keys already available. Online key lookup and account sealing require an internet connection.</p>
        <button type="button" className="qred-secondary-action" onClick={onPrepareOffline}>Prepare for offline checking</button>
      </details>
      {onRequestWallet && <details><summary>Wallet age check (experimental)</summary>
        <p>Use your mobile driver’s license to show whether you’re 18 or older. QRed asks for a yes or no answer without requesting your birth date.</p>
        {hasCheck && <p>Starting a wallet check clears your current document check.</p>}
        <button type="button" className="qred-secondary-action" onClick={onRequestWallet}>Check age 18+ with wallet</button>
      </details>}
    </div>
    <section aria-labelledby="qred-issuing-authorities">
      <h2 id="qred-issuing-authorities">For issuing authorities</h2>
      <p>Help QRed match barcode fields to the printed labels on your documents.</p>
      <p><a href="mailto:greyphilosophy%2BQRed@gmail.com">Email us</a> your barcode specification, field definitions and a sample document with a test barcode.</p>
      <p><strong>Use fictional data only.</strong> Never send real records or private keys.</p>
    </section>
    {!restricted && <><RememberedKeys /><OfflineSources /></>}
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

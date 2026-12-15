import { useState } from "react";
import { readSigningKeyFile } from "../signingKeys.js";
import { releaseBody, reviewRelease, signRelease } from "./registry.js";
import { downloadJson } from "./download.js";

export function RegistryOperator() {
  const [review, setReview] = useState(null);
  const [result, setResult] = useState(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action) {
    setBusy(true);
    setNotice("");
    setResult(null);
    try { await action(); }
    catch { setNotice("Check the release dates, payload and dedicated Ed25519 key. No signature was exported."); }
    finally { setBusy(false); }
  }

  return <details>
    <summary>Sign the issuer registry</summary>
    <p>Work offline on a controlled installation. Compare the entire list and SHA-256 with your independently reviewed release. Use a dedicated disposable registry key for this evaluation.</p>
    <button type="button" disabled={busy} onClick={() => run(async () => setReview(await reviewRelease(releaseBody)))}>Review registry payload</button>
    {review && <>
      <p>Payload SHA-256<br /><code>{review.payloadSHA256}</code></p>
      <pre>{JSON.stringify(review.list, null, 2)}</pre>
      <label>I approve these exact bytes. Choose the registry private key to sign locally.
        <input type="file" disabled={busy} onChange={event => {
          const file = event.target.files[0];
          event.target.value = "";
          if (file) void run(async () => setResult(await signRelease(releaseBody, await readSigningKeyFile(file, "private"))));
        }} />
      </label>
    </>}
    {notice && <p role="alert">{notice}</p>}
    {result && <>
      <p>Signature verified. Compare this public key with the independently approved pin before distribution.</p>
      <code>{result.pin.publicKey}</code>
      <p><button type="button" onClick={() => downloadJson("registry-key.json", result.pin)}>Save public pin</button>{" "}
        <button type="button" onClick={() => downloadJson("registry-signature.json", result.proof)}>Save signature</button></p>
    </>}
  </details>;
}

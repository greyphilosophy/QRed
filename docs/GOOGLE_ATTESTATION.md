# Google document attestations

For Microsoft and Amazon setup and the shared account protocol, see [account attestations](ACCOUNT_ATTESTATION.md). This guide retains Google-specific eligibility and compatibility details.

QRed can attest documents after Google sign-in, with no email/SMS service or paid authentication subscription. Local private-key sealing remains available and works offline. Google is disabled until this installation has a trusted authority key and the server configuration below.

The claim is deliberately limited: QRed authenticated a Google account associated with the recorded email, and attested the prepared document fingerprints at the recorded server time. The display name comes from the Google profile; QRed does not accept a manually entered name. If Google supplies no profile name, add one to that Google profile or use local private-key sealing. A Google profile name does not prove legal identity, organization authority, authorship, or the truth of the document. Exact extracted text remains the primary reference. Optional binary page evidence includes signed lossy grayscale thumbnails and line coordinates; it cannot authenticate every original pixel or guarantee detection of photo substitutions. See [page references](PAGE_REFERENCES.md).

The sign-in button uses Google's pre-approved artwork, bundled locally with QRed.
It starts the existing document-bound OAuth popup flow. Displaying the button
does not load Google's JavaScript SDK, remote fonts, or other third-party assets.
See the [artwork provenance](../frontend/src/assets/README.md).

## Enable it on the existing Cloudflare Free plan

Keep Workers on the Free plan. No paid plan, email provider, SMS account, or identity broker is required by this implementation. Workers Free has a daily request allowance and a per-request CPU limit. The service caps documents at 100 pages and signs one page per request. A cold Worker also checks its authority key pair. Production CPU usage still needs to be measured in Cloudflare after deployment; local tests cannot certify its CPU accounting. At a limit, the operation fails with an error; the app does not upgrade a plan or purchase capacity.

1. Register a **Web application** OAuth client in a Google Cloud project. Configure the consent screen with the application homepage and privacy policy. Request only `openid email profile`. Add the exact authorized redirect URI `https://qred.org/api/auth/google/callback`. Publish the OAuth application for its intended audience; while it is in testing, only configured test users can use it. Google Workspace administrators can still prohibit this application.

2. Generate a dedicated QRed authority key **on your own machine**, from `frontend/`:

   ```sh
   node scripts/createAttestationKey.mjs /secure/path/qred-authority.private-key.txt
   ```

   Choose an existing secure directory. The script writes a new private seed file and refuses to overwrite a file. It prints the file path, public key and public key ID, never the private seed. It also adds the public key to `src/trustedAuthorities.json`. Back up the private file securely. Commit the **public JSON file only**, so every verifier build carries the same trust anchor. The private filename is ignored by Git. Never use the demo/test key as the authority.

   For a public key beginning with the exact characters `QRed`, add `--prefix QRed`:

   ```sh
   node scripts/createAttestationKey.mjs /secure/path/qred-authority.private-key.txt --prefix QRed
   ```

   Prefixes are case-sensitive and may contain 1–4 Base64URL characters. The generator repeatedly creates fresh random Ed25519 key pairs and keeps the first matching public key, together with its matching private seed. Four specified characters take approximately `64^4 = 16,777,216` attempts on average; completion time is random. Progress shows attempts and speed, and Ctrl+C cancels. The script uses only Node's built-in modules, needs no npm installation or network access, and prints the resulting **public** key. Run the production search on the device where you will keep the private key. This changes the key's appearance, not how QRed authenticates it; anyone can generate a different key with the same prefix.

3. Set these non-secret Worker variables in the configuration actually used to deploy. Keep the repository-root and `frontend/wrangler.jsonc` configurations consistent:

   | Variable | Value |
   | --- | --- |
   | `QRED_ORIGIN` | `https://qred.org`, without a trailing slash |
   | `QRED_GOOGLE_CLIENT_ID` | The Google web client's ID |
   | `QRED_ATTESTATION_KEY_ID` | The ID printed by the key-generation script |

   Set `QRED_GOOGLE_CLIENT_SECRET` and `QRED_ATTESTATION_PRIVATE_KEY` as **encrypted Worker secrets**, not plain variables or `VITE_` variables. From `frontend/`, Wrangler can read the key through stdin without placing it in shell history or command arguments:

   ```sh
   npx wrangler secret put QRED_GOOGLE_CLIENT_SECRET
   npx wrangler secret put QRED_ATTESTATION_PRIVATE_KEY < /secure/path/qred-authority.private-key.txt
   ```

4. Build and deploy the frontend and Worker together. **No database, migration, session store, or cleanup schedule is needed.** The Pages build bundles the Worker dependencies into `_worker.js`; `_routes.json` limits invocation to `/api/*`, leaving static app resources outside the Functions request allowance. For **Pages** hosting, configure variables and secrets on that Pages project instead of using Worker commands.

   Both Wrangler configurations explicitly set `triggers.crons` to `[]` so deployment removes the previous hourly cleanup trigger. When upgrading the previous database-backed implementation, also remove its `QRED_AUTH_DB` binding and `QRED_DAILY_SIGNIN_LIMIT` variable from any separately maintained deployment settings. This code does not delete an existing database or any old records; an operator who previously deployed it must separately handle that old data.

5. Test a Gmail account and an eligible Workspace account on the real deployment. Check that an unrelated external email address is refused, cancellation works, and both verifier routes can verify the resulting QR with networking disabled after loading. Check Cloudflare CPU and request metrics while sealing representative multipage documents. A local fixture tests the protocol but cannot establish real Google consent-screen configuration, domain routing, or Free-tier CPU usage.


## User experience, privacy and verification

Use the [shared account attestation contract](ACCOUNT_ATTESTATION.md) for the current session, provider validation, commitment and privacy rules. Google-specific eligibility and trust remain documented there. Both per-page commitments and the finished-file fingerprint with bounded metadata are sent to the Worker; original PDF bytes, text and user keys are not sent. The commitment binds the complete signed page body, including binary evidence, not just canonical text. New outputs require [final PDF receipts](FINAL_PDF_RECEIPTS.md).

Google uses the existing QRS4 attestation envelope and Google signing domain. See [compact records](COMPACT_SEALS_V3.md) and [account attestations](ACCOUNT_ATTESTATION.md) rather than duplicating wire details here. Recipients verify using the bundled authority key, and unknown authorities remain unverified. The five-minute session is fixed; retrying cannot extend it.

Real consent and callback behavior, deployment configuration and hosting resource limits must be checked separately from synthetic protocol tests. The retired database-backed flow's daily sign-in counter is not supported; hosting-layer limits still apply.

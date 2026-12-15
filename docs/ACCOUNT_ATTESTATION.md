# Account sign-in and document attestations

**To keep fingerprints on this device**, select **Use a private key · offline**
(accessible name **Private key (offline)**) before choosing the PDF. Stay in
that mode. Switching later cannot recall requests already sent.

[Configure a deployment](#configuration-on-cloudflare) · [Diagnose a failure](#troubleshooting)
· [Check the protocol](#shared-protocol-and-isolation) · [Test a release](#validation-before-release)

## What a seal attests

QRed authenticates a provider account and signs the document fingerprints
with that identity and QRed's server time. Anyone who reads the seal can
recover the profile details and signed content. A profile name cannot prove
legal identity, authorship, signing authority or the truth of a claim.

| Provider | Signed subject | Email checks |
| --- | --- | --- |
| Google | `sub` | Requires `email_verified: true` and a Gmail address or valid Workspace `hd` claim. |
| Microsoft | `tid:sub` | Provider-reported and mutable. QRed requires `email` and never substitutes `preferred_username` or UPN. |
| Amazon | `user_id` | Provider-reported through the authenticated customer profile. |

Compare subjects within the same provider. Microsoft subjects include the
tenant ID. QRed requires a provider-supplied name and email. Neither can be
typed in. Both verifiers label Microsoft and Amazon email as provider-reported.
QRed does not independently verify control of those mailboxes.

Verifiers check the signature offline with a bundled authority key. An
unknown key leaves the seal unverified. The [account issuer list](TRUSTED_ISSUERS.md#bundled-account-issuers)
identifies QRed only for its own key. Offline copies need an update to learn
of a revoked authority key.

## Restricted verification and signing boundary

The ordinary browser verifier and the
[restricted browser session](BROWSER_CRYPTO.md#restricted-session-in-the-app)
use Go to check existing v4 signatures with the installed authority key, including
the signed identity and timestamp, page commitments and exact PDF receipt.
The browser interface never takes an account authority key from the
document, a user-selected key file or the issuer registry. Restricted
sessions also ignore caller-supplied key maps. A valid signature establishes what the authority signed.
It gives no evidence about which cryptographic module issued the signature.

The current [Worker](../frontend/worker/accountAuth.js) imports the authority
seed, checks the key pair, then uses `crypto.subtle.sign("Ed25519", …)`
for pages and the final receipt. Cloudflare lists [Ed25519 support](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)
and describes [FIPS cipher suites for TLS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/cipher-suites/compliance-status/).
Neither identifies the module version, covered operating environment and
approved signing service for this deployment. The December 2026 review
found insufficient evidence for a FIPS 140-3 signing claim.

Keep sign-in, status, completion and issuance disabled in the restricted
client. Deploy only the static client on a dedicated restricted origin.
The restricted `build:pages` output omits the account Worker and its API
routes. Exclude all credentials there. Check for separately deployed routes
on the same origin. A client setting cannot disable a separate Worker. In standard mode the Worker continues
to hold the authority secret. Never place it in a distributed browser build.
For browser-only signing, provision an independent Ed25519 key and use v3.
This establishes control of the key without asserting an OAuth identity.

Before including account issuance, record the applicable CMVP certificate
and policy, exact deployment and key lifecycle, approved mode, per-service
evidence and failure tests for both signing calls. Include the identity and
session protection services in the review. If no such evidence is available,
a replacement must retain independent account authentication and protected
authority key custody. An extra client signature cannot establish those facts.

## Mobile sign-in, one direct provider tab

1. **Prepare.** By default, selecting a PDF starts account preparation when
   sign-in is available. The browser computes the ordered SHA-256 page
   commitments once per preparation. **Before you choose a provider**, it
   sends them to the QRed Worker for each enabled provider. Each session lasts
   five minutes from its start. Refreshing links can send the commitments again.
2. **Sign in.** Preparation opens no tabs. Once a validated link is ready,
   tap it to open the provider directly. If switching from private-key mode,
   tap once to start preparation and again when ready.
3. **Return to QRed.** After verification, the sign-in tab displays success
   and tries to close. If it stays open, follow the
   [return steps](USER_GUIDE.md#account-signing). A failed callback leaves
   the error visible. The original app or tab keeps the PDF and evidence
   in memory.
   Only a verified Worker session can authorize sealing. Closing a tab
   cannot authorize it.

The installed app handles links under `/app/`. The browser handles
`/api/auth/{provider}/callback` even when the PDF is open in the app.
If the provider rejects a code, check the original session before starting
again. A second exchange can fail after a successful one. A rejection alone
does not tell us whether a previous exchange succeeded.

Editing layouts pauses preparation. Changes can affect commitments across
the whole document. A placement retry can reuse compatible local evidence
but requires fresh links, authorization and signatures. Changing PDFs,
choosing offline mode or retrying clears unused sessions when possible.

### What crosses the network

| Destination | Data received |
| --- | --- |
| QRed Worker | Page commitments, account and session metadata. Final signing also sends the finished PDF fingerprint, byte length and original and final page counts. |
| Identity provider | OAuth login request. QRed sends no document fingerprints to the provider. |

The browser keeps PDF bytes, filename, text, images, raw document root,
preview, placement coordinates and local private keys on the device. The
fingerprints are **unsalted**. Anyone with access to the server's request
data can recognize repeats or test guesses about known files or pages,
even over HTTPS.

## Configuration on Cloudflare

**Existing deployment?** Keep its origin, authority ID, public key and
private seed. **Do not generate a new authority key when adding a provider.**
For planned rotation, follow the [account issuer procedure](TRUSTED_ISSUERS.md#bundled-account-issuers).

### New installation only

Create a dedicated Ed25519 account authority on the device that will hold
the seed. Never use the demo key or the issuer registry signing key.

1. Choose an existing secure directory outside the checkout. From `frontend/`,
   run the [generator](../frontend/scripts/createAttestationKey.mjs) once.

   ```sh
   node scripts/createAttestationKey.mjs /secure/path/qred-authority.private-key.txt
   ```

   For an optional prefix, append `--prefix QRed` to that command. The script
   accepts 1–4 case-sensitive Base64URL characters. It tries random pairs
   until one matches, reports progress and accepts Ctrl+C to cancel. Four
   characters average 16,777,216 attempts. Anyone can match the prefix.
   The script needs only Node's built-in modules and can run offline.
2. Back up the private file securely. The script requires `.private-key.txt`,
   refuses to overwrite files and prints only the path, public key and ID.
   Commit **only** the updated [public key list](../frontend/src/trustedAuthorities.json).
3. Set `QRED_ORIGIN` to the HTTPS origin without a trailing slash and
   `QRED_ATTESTATION_KEY_ID` to the printed ID. Set the private seed as an
   encrypted secret. For Workers, pass it through stdin from the project
   directory to keep it out of arguments and shell history.

   ```sh
   npx wrangler secret put QRED_ATTESTATION_PRIVATE_KEY < /secure/path/qred-authority.private-key.txt
   ```

### Provider settings

Keep public variables consistent in both the [root](../wrangler.jsonc) and
[frontend](../frontend/wrangler.jsonc) Wrangler configurations. Register the
exact callback below for qred.org. For another site, replace the origin with
its `QRED_ORIGIN`.

| Provider | Public variable | Encrypted secret | Callback |
| --- | --- | --- | --- |
| [Google](GOOGLE_ATTESTATION.md) | `QRED_GOOGLE_CLIENT_ID` | `QRED_GOOGLE_CLIENT_SECRET` | `https://qred.org/api/auth/google/callback` |
| [Microsoft](#microsoft) | `QRED_MICROSOFT_CLIENT_ID` | None | `https://qred.org/api/auth/microsoft/callback` |
| [Amazon](#amazon) | `QRED_AMAZON_CLIENT_ID` | `QRED_AMAZON_CLIENT_SECRET` | `https://qred.org/api/auth/amazon/callback` |

Use the deployed Worker's **Variables and Secrets** or
`npx wrangler secret put NAME` from its project directory. On Pages, set
variables and secrets on the Pages project instead. Keep secrets out of
Wrangler `vars`, `VITE_*`, client code, Git, issues and chat.

### Microsoft

1. [Register an app](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
   in [Microsoft Entra](https://entra.microsoft.com/) for organizational
   directories and personal accounts.
2. Under **Authentication**, register the callback as **Single-page application**
   (SPA). Remove any **Web** registration for that URL. Browser code exchange
   requires SPA support for cross-origin requests. Leave implicit and hybrid
   grants off.
3. Copy the **Application (client) ID** to the public variable.
   **Do not generate a client secret.** The browser uses
   [authorization code with PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow).
4. Configure branding, homepage, privacy, publisher and consent details.
   QRed requests only `openid email profile`. It uses no Graph, mailbox or
   offline access. Organizations can require admin consent or block access.

### Amazon

1. In the [Login with Amazon console](https://developer.amazon.com/loginwithamazon/console/site/lwa/overview.html),
   create or enable a QRed [Security Profile](https://developer.amazon.com/docs/login-with-amazon/security-profile.html)
   for a website. Supply a description, [privacy notice](https://qred.org/privacy)
   and requested branding.
2. Under **Web Settings → Edit**, add the exact callback to **Allowed Return
   URLs**. An allowed JavaScript origin alone is insufficient. Omit trailing
   slashes, queries and fragments.
3. Save the Client ID and encrypted secret as [above](#provider-settings).
   QRed uses the [authorization code grant](https://developer.amazon.com/docs/login-with-amazon/authorization-code-grant.html)
   with PKCE and only the `profile` scope. It needs no Amazon Pay, Alexa,
   shipping information or JavaScript SDK.

### Deploy or upgrade

[Deploy the frontend and Worker together](DEPLOYMENT.md). Pages bundles
`_worker.js` and routes only `/api/*` to Functions. Account signing requires
no database, session store, migration or cleanup schedule.

For older database-backed deployments, remove `QRED_AUTH_DB` and
`QRED_DAILY_SIGNIN_LIMIT` from separately managed settings. Both Wrangler
files set `triggers.crons` to `[]` to remove hourly cleanup. Operators remain
responsible for existing databases and records. Hosting limits still apply.

## Troubleshooting

Share only the sanitized callback error. Never share a callback URL,
authorization code, cookie, token, raw provider response or secret.

| Symptom | Check |
| --- | --- |
| Provider unavailable | `GET /api/auth/config` reports configured methods without exposing secrets. A true value checks configuration presence only. At session start the Worker checks the authority key pair. |
| Missing cookie or expired session | Cancel in the original tab. Retry in the same browser profile with fresh links. |
| Google or Amazon exchange failure | Check the client credentials for `invalid_client`, the code and callback for `invalid_grant`, or app permissions for `unauthorized_client`. Only bounded HTTP statuses and approved OAuth codes appear. Timeouts, redirects and invalid JSON have separate diagnostics. |
| Microsoft exchange or CORS failure | Check the exact [SPA registration](#microsoft). |
| Microsoft verification failure | Check the category from `/api/auth/microsoft/complete`. Key availability or tenant scope, signature, claims, nonce, timestamps and profile errors are distinct. A nonce mismatch requires a new attempt. |
| Amazon verification failure | Distinguish token-info from profile retrieval. Check for expiry, wrong audience, missing fields or mismatched user IDs. |
| Missing name or email | Complete the profile or grant access. Microsoft can omit email despite the requested scope. Use another method if the provider omits a required field. |
| Session receipt failure | The Worker could not save the verified session. Retry before attempting to seal again. |

### Google callback diagnostics

At `/api/auth/google/callback`, distinguish exchange errors above from
unavailable keys, malformed or expired tokens, invalid signatures or claims,
and receipt creation failures. A category alone cannot establish provider
compromise. Check [email eligibility](#what-a-seal-attests).

## Shared protocol and isolation

The [Worker](../frontend/worker/accountAuth.js) can handle each request
in a fresh instance. Legacy Google entry points wrap the shared code.
Replace `{provider}` below with `google`, `microsoft` or `amazon`.

1. `POST /api/auth/{provider}/start` fixes the ordered page commitments.
   PKCE, random state, an encrypted HttpOnly cookie and a separate in-memory
   browser secret bind the request to the browser and document.
2. A validated link opens the provider with `target="_blank"` and
   `rel="noopener noreferrer"`. There is no intermediate QRed page.
   QRed hosts its own provider marks and runs no provider SDK in the
   document tab.
3. `GET /api/auth/{provider}/callback` validates state and the pending
   cookie. The Worker verifies the provider response before issuing a
   receipt cookie. The browser cannot choose the authenticated identity.
4. The original tab polls `POST /api/auth/{provider}/status`. Once ready,
   it sends the credentials, commitments and page index to
   `POST /api/attest/{provider}` for each of 1–100 pages.
5. After rendering, the browser calls `POST /api/attest/{provider}/finalize`
   with the same credentials and commitments plus `pdfDigest`, `pdfLength`,
   `originalPages` and `finalPages`. The Worker checks the ready session,
   commitments and deadline. It recreates the page signatures to derive
   the ordered record root itself. A separate signature domain binds
   that context to the PDF digest.
6. The browser verifies the [final receipt](FINAL_PDF_RECEIPTS.md) against
   its own bytes and authenticated records before embedding it and saving.
   Failure or expiry stops the download. Cleanup uses
   `POST /api/auth/{provider}/finish` after finalization, error or cancellation.

[Session encryption](../frontend/worker/accountSession.js) binds provider,
client ID, origin and authority key. Provider-specific cookie names isolate
cleanup. Renaming a cookie cannot bypass encryption. Retries cannot change
a ready session's identity, commitments, server timestamp or original
deadline. Clearing cookies cannot revoke a stolen copy paired with the
browser secret. It remains bound to that document until expiry.

### Cloudflare Worker outbound OAuth requests

The Worker sends codes and secrets only to fixed Google and Amazon token
endpoints. It uses [manual redirect handling](https://developers.cloudflare.com/workers/runtime-apis/request/)
and rejects every HTTP 3xx response without following, logging or returning
`Location`. The former `redirect: "error"` option threw a Worker
`TypeError` before exchange and appeared as a network timeout.

### Provider validation

[Provider checks](../frontend/worker/authProviders.js) use fixed endpoints.
Neither receipt cookies nor seals contain provider access, refresh or ID tokens.

**Google and Microsoft.** Require a signed RS256 ID token with the exact
issuer, configured audience, matching session nonce, valid expiry, valid
`nbf` when present and integer `iat`. Check any `azp` against the client ID.
The clock tolerance is 30 seconds.

- **Google** allows issuance up to five minutes ago or 30 seconds ahead.
  The token may predate the request by at most 30 seconds.
- **Microsoft** requires a v2 token, GUID tenant and a
  [signing key scoped to the tenant issuer](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens#validate-the-issuer).
  The [same-origin callback](../frontend/worker/microsoftSpaCallback.js)
  receives the one-time PKCE verifier and public client ID. It strips the
  code from the address bar, uses a nonce-based CSP, disables caching and
  avoids browser storage. It redeems the code with Microsoft and sends only
  the ID token and request ID to `POST /api/auth/microsoft/complete`.
  Microsoft's [`iat`](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference)
  can reflect earlier authentication. It must be nonnegative, earlier than
  `exp` and at most 30 seconds ahead. The exact signed nonce and unexpired
  document session remain mandatory. The deadline says nothing about
  when the user last entered a password.
- **Amazon** issues an opaque access token. The Worker checks the audience,
  Amazon issuer and remaining lifetime through token-info. Its `exp` counts
  remaining seconds. The Worker retrieves the [customer profile](https://developer.amazon.com/docs/login-with-amazon/obtain-customer-profile.html)
  with a Bearer header and requires the same user ID. QRed records its own
  server time after validation.

## Compact format and compatibility

Account seals use QRS4. [Local signatures](COMPACT_SEALS_V3.md) use v3,
v6 or v7. The [signed identity](../frontend/src/identityCodec.js) begins
with one byte. Bits 0–3 select Google (1), Microsoft (2), retired Facebook
(3, verification only) or Amazon (4). Bit 4 marks a provider-supplied name.
A clear bit supports legacy self-declared names. Bits 5–7 must be zero.

Email, name and subject follow, each prefixed by a one-byte length.
Their UTF-8 limits are 254, 160 and 255 bytes respectively. Microsoft's
tenant prefix uses 37 subject bytes. Before sign-in, QRed reserves identity
space and never adds a QR solely for extra visual evidence.

The [page commitment](../frontend/src/attestation.js) covers the complete
signed body, including binary evidence. Current v4 records omit the old
32-byte per-page salt. The signed message contains the domain, a zero byte,
timestamp, key ID, encoded identity and commitment. Google retains
`QRed Google document attestation v1` and its existing encoding. Other
providers use `QRed account document attestation v1`. Changing providers
invalidates the signature. Update older offline copies to read newer provider IDs.

## Validation before release

Automated tests use synthetic provider replies, real RSA and Ed25519
signatures and Chromium tabs and cookies. They cover token rules, provider
substitution, renamed cookies, configuration changes, HTTP errors, redirect
rejection (301/302/303/307/308), local processing, cleanup and offline checks.

After deployment, test each provider with a real account and a fictional
multipage PDF. Check cancellation and retry. For Microsoft, test personal
and permitted work or school accounts. Disconnect after preparing both
`/` and `/verify.htm`. Verify the saved file, provider, name and email on
each route. Test private-key sealing offline. Check CPU and request metrics
under representative load. Local tests cannot establish live consent,
provider approval, callback routing or Cloudflare resource usage.

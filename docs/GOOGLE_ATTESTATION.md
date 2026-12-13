# Google document attestations

Use this guide to configure Google sign-in. The [account guide](ACCOUNT_ATTESTATION.md)
covers shared keys, session security, Microsoft and Amazon.

**Keep the existing account authority key.** Only a
[new installation](ACCOUNT_ATTESTATION.md#new-installation-only) needs a new key.

## Enable it on the existing Cloudflare Free plan

1. Register a **Web application** OAuth client in Google Cloud.
   Configure the consent screen with the homepage and privacy policy.
   Request only `openid email profile`.
2. Register the [exact Google callback](ACCOUNT_ATTESTATION.md#provider-settings)
   for your origin. Publish to the intended audience. In testing mode,
   configure test users. Workspace administrators can still block access.
3. Set the public `QRED_GOOGLE_CLIENT_ID` in the deployment configuration.
   Store `QRED_GOOGLE_CLIENT_SECRET` as an encrypted secret. For Workers,
   run this from the project directory.

   ```sh
   npx wrangler secret put QRED_GOOGLE_CLIENT_SECRET
   ```

4. [Deploy the Worker and frontend](ACCOUNT_ATTESTATION.md#deploy-or-upgrade).
   For Pages, configure the secret on the Pages project.
5. Run the [release checks](ACCOUNT_ATTESTATION.md#validation-before-release)
   with Gmail and an eligible Workspace account. Confirm QRed refuses a
   Google account with an unrelated external email and no hosted domain.
   For failures, see [callback diagnostics](ACCOUNT_ATTESTATION.md#troubleshooting).

QRed requires no paid authentication subscription, email service, SMS or
identity broker. Workers Free has daily request and per-request CPU limits.
Allow for one request per page, finalization and a key-pair check on cold
start. Exceeding capacity can stop sealing. QRed never purchases an upgrade.

## User experience, privacy and verification

Select **Use a private key · offline** before choosing the PDF to keep page
fingerprints local. Otherwise [account preparation](ACCOUNT_ATTESTATION.md#what-crosses-the-network)
can send fingerprints to QRed before sign-in.

Google must supply a profile name. If missing, add one to the Google
profile or sign with a local key. See [email eligibility and the limits
of account verification](ACCOUNT_ATTESTATION.md#what-a-seal-attests).
QRed bundles Google's [approved button artwork](../frontend/src/assets/README.md).
Displaying it loads no provider SDK, remote fonts or third-party assets.

[Google v4 compatibility](ACCOUNT_ATTESTATION.md#compact-format-and-compatibility)
preserves the original signing domain. For printed copies, compare the
signed text with the paper. [Page references](PAGE_REFERENCES.md) can include
lossy grayscale thumbnails and line coordinates. They can miss a changed image.

# QRed

QRed is an experimental, publicly documented format and source-available
reference implementation for tamper-evident PDF and paper documents.
[Open QRed](https://qred.org/) — no native app required.

QRed embeds signed page evidence in ordinary binary QR messages. A separate
navigation QR or readable address opens the verifier. Original PDFs, photos,
recognized text and local private keys stay on your device. Local sealing
and checking work offline once required resources and trust keys are available.

## Quick Start

### Seal a PDF

1. Open QRed and choose **Seal PDF**.
   To keep page fingerprints on your device, select **Private key (offline) before
   choosing a PDF**. Otherwise, when account signing is available,
   QRed can receive page fingerprints while preparing sign-in links, before
   you choose a provider. The PDF and its text stay on your device.
2. Choose a PDF. The default adds watermarks and extra seal sheets as needed.
   Optionally [edit individual pages](docs/USER_GUIDE.md#edit-individual-pages)
   to change the layout or position a QR code.
3. Use your local key or sign in with a configured Google, Microsoft or Amazon
   account. For [local signing](docs/USER_GUIDE.md#local-signing-keys), keep
   Ed25519 (the default) for the smallest seals. For post-quantum signatures,
   ML-DSA-44 can fit a small page in one QR code. ML-DSA-65 offers a higher
   security category and needs multiple codes. Save the private key securely
   and share only its public key. If you [publish that key](docs/EXTERNAL_KEYS.md),
   you can include its public identifier in the seal. With Ed25519 you
   can also [publish a signing key on GitHub or GitLab](docs/USER_GUIDE.md#publish-an-ed25519-key-on-github-or-gitlab).
4. Save the sealed PDF. New outputs include a final-file receipt.

### Check a printed document or PDF

Open QRed from the printed navigation code or address. Under **Check document**
choose **Camera** or **File**. If a local-key seal requires an issuer public
key, open the independently trusted key inside the document check. Account
seals use bundled authority keys. The [trust sources table](docs/USER_GUIDE.md#trust-sources)
explains what each result establishes and which checks work offline.

If QRed lacks a key, you may be able to [look it up](docs/USER_GUIDE.md#look-up-a-public-key).
Only with your approval, the browser contacts the displayed did:web domain,
cheqd resolver, GitHub or GitLab. The host sees the requested identifier
or username and your IP address.
Confirm the identifier independently. A signature match alone cannot identify
the signer or authorize an issuer.

After verifying a local-key signature, choose [Remember this signing key](docs/USER_GUIDE.md#remember-a-signing-key)
to recognize it offline on later documents. Only save keys on a browser profile you trust.
Eligible domain matches can also show an organization from the Research
Organization Registry, a parent government domain from CISA or a bank
that reported the exact website host to FDIC BankFind. These are directory
matches only. Confirm the signer and their authority independently.

- An exact PDF result shows signer information and authenticates the complete
  issued file and ordered signed records without OCR.
- For page review, check **Signer information** first, then choose
  **Continue to page review**. The review summary shows the signer again.
- For an account seal, compare the full email address with one you already
  trust for the signer. Anyone can choose a familiar display name.
- An authentic seal proves signed evidence, not that every visible mark is
  unchanged. For photos and other copies, compare independently read text
  and visual evidence and review unresolved findings.
- For appended bundles, collect every piece before checking original pages.
  Missing or untrusted evidence is not an all-clear.

For a [W3C short-form birth certificate](docs/USER_GUIDE.md#check-a-birth-certificate-qr) with a QR or PDF417 barcode,
include the full page in the scan. If the signature passes, QRed reads
the page on your device and flags differences from the signed fields for
review. The app downloads QRed’s [signed issuer list](docs/TRUSTED_ISSUERS.md)
at startup and hourly while online, independently of scans. The first signed
list contains no approved issuers. Individual certificate revocation remains unavailable.
See [registry administration](docs/REGISTRY_ADMIN.md) and the
[NAPHSIS compatibility assessment](docs/NAPHSIS.md).

For a [driver’s license with a signed W3C PDF417 barcode](docs/USER_GUIDE.md#check-a-pdf417-license-barcode),
check **Signature coverage** before comparing the signed fields with the front
of the card. An ordinary license barcode alone cannot authenticate any fields.

For a [SMART Health Card](docs/USER_GUIDE.md#check-a-smart-health-card),
scan the QR code or open a `.smart-health-card` file. The app checks the
signature against a signed VCI Directory snapshot on your device. If a listed
issuer's key is missing, you may be able to request its public keys directly
from the displayed website. This requires your approval. Open
**Signed fields** to compare the supported values, then **Finish & clear**.

For an [ISO mdoc file](docs/USER_GUIDE.md#check-an-iso-mdoc-file), choose **File**.
QRed checks the issuer signature, validity dates and disclosed data elements
on the device. Add a photo or PDF page to compare its visible fields against
the disclosed mdoc values. The issuer trust result depends on the issuing authority
certificates in that release. For supported US mobile driver’s licenses, QRed
ships [selected authorities from Universal Verify and state publications](docs/TRUSTED_ISSUERS.md#mdoc-authority-certificates).
Where available, signed revocation lists identify revoked document signer
certificates. Individual license status remains unknown. About QRed shows
source dates and digests. Supported browsers also offer a
[wallet age check](docs/USER_GUIDE.md#check-age-18-with-a-wallet) that requests
the signed 18+ claim and verifies device possession for that request.

Before disconnecting, [prepare the verifier for offline use](docs/USER_GUIDE.md#offline-and-cleanup).
See the [user guide](docs/USER_GUIDE.md) for layouts, keys, capture and review.

## Security Model

PDF processing, OCR and local-key signing happen in the browser. Optional
account sealing sends deterministic, unsalted page commitments, a finished-file
fingerprint, byte length, page counts and account/session metadata to the QRed
Worker, not PDF bytes or document text. Fingerprints permit correlation or
content guesses; signing and compression do not provide confidentiality.
Public account trust anchors are bundled in the verifier.

QRed is not a standards certification, legal identity service, forensic
guarantee, or approval to process regulated records. OCR can miss changes;
synthetic tests do not establish physical print/phone reliability.
See [privacy](https://qred.org/privacy.html), [security](https://qred.org/security.html),
[terms](https://qred.org/terms.html), and [data deletion](https://qred.org/data-deletion.html).

## Developer orientation

Start with [AGENTS.md](AGENTS.md), the [documentation map](docs/README.md),
[architecture](docs/ARCHITECTURE.md), and [business requirements](BUSINESS_REQUIREMENTS.md).

### Run the demo

With Node 24 installed:

```sh
cd frontend
npm ci
npm start
```

### Run tests

See [development checks](docs/DEVELOPMENT.md) for prerequisites and unified
commands. The [test inventory](docs/TEST_INVENTORY.md) and
[requirements traceability](docs/requirements-traceability.json) map tests
to their purposes. The [physical benchmark](docs/PHYSICAL_PRINT_BENCHMARK.md)
and [live deployment checks](docs/LIVE_DEPLOYMENT_CHECKS.md) are separate gates.

### Deploy to Cloudflare

See [deployment instructions](docs/DEPLOYMENT.md) and
[account configuration](docs/ACCOUNT_ATTESTATION.md).

## Status

The experimental format can evolve. The [technical specification index](TECHNICAL_SPECIFICATION.md)
identifies current wire contracts. Retired hidden-padding QR images require
re-sealing; cached offline copies may need refreshing.

## License

The reference implementation uses the [PolyForm Noncommercial License 1.0.0](LICENSE).
It is source-available, not OSI-approved open source. Prior Apache-licensed
versions retain their previously granted rights. Third-party components retain
their license terms. Commercial licensing inquiries should go to the maintainer.
See [licensing and compatibility](docs/LICENSING_AND_COMPATIBILITY.md) for
the precise scope and patent/conformance limitations.

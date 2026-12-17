# QRed

[Open QRed](https://qred.org/) to seal a PDF or check a document in your
browser. No installation or sign-in is needed to verify a document.

QRed puts signed page information in QR codes. With the signer's trusted
public key, you can check an unchanged PDF or compare a printout with what
the signer sealed. For example, QRed can flag a changed year on a letter
even when its original QR code still verifies.

## Quick Start

### Check a printed document or PDF

1. Under **Check document**, choose **Camera** for paper or **File** for a PDF or photo.
   If there are separate seal sheets, collect every piece first.
2. Check **Signer information**. Confirm the [public key](docs/USER_GUIDE.md#look-up-a-public-key)
   or full account email or wallet address through a channel you trust. A signature alone cannot
   establish someone's authority to issue a document.
3. **Exact PDF verified** means the file matches the issued PDF. For paper or
   other copies, [review the flagged areas](docs/USER_GUIDE.md#review-results).
   Check important details yourself. Text recognition can miss changes.

### Seal a PDF

1. Choose **Seal PDF**. To keep page fingerprints on your device, select
   **Use a private key · offline** before **Choose PDF**. To use MetaMask or
   a compatible browser wallet, choose [**Sign with wallet**](docs/USER_GUIDE.md#ethereum-wallet-signing)
   first. In account mode QRed can receive page fingerprints before sign-in.
2. Choose the PDF. Keep the automatic layout or [edit individual pages](docs/USER_GUIDE.md#edit-individual-pages).
3. [Use your key](docs/USER_GUIDE.md#local-signing-keys), approve both wallet signatures or [sign in with an account](docs/USER_GUIDE.md#account-signing).
   Check the saved PDF before sharing it. Share only the public key.

### Check a credential

Use the main app for [birth certificates](docs/USER_GUIDE.md#check-a-birth-certificate-qr),
[PDF417 licenses](docs/USER_GUIDE.md#check-a-pdf417-license-barcode),
[SMART Health Cards](docs/USER_GUIDE.md#check-a-smart-health-card),
[mobile license files](docs/USER_GUIDE.md#check-an-iso-mdoc-file),
[nearby wallets](docs/USER_GUIDE.md#check-a-nearby-mobile-license)
and [wallet age checks](docs/USER_GUIDE.md#check-age-18-with-a-wallet).
See the [trust sources table](docs/USER_GUIDE.md#trust-sources) for coverage and limits.

## Security Model

Your PDF, photos, recognized text and private keys stay on your device.
**Seals are readable.** Anyone with a compatible reader can recover sealed
content and account details. An approved online key lookup can reveal the
issuer and your IP address to the displayed site.

QRed saves the verifier automatically. [Check offline readiness](docs/USER_GUIDE.md#offline-and-cleanup) before disconnecting.
Account signing and online key lookup require a connection.
[Verify a signed offline release](docs/DEPLOYMENT.md#verify-an-offline-release)
to check the app and the bundled registries independently.

[Privacy](https://qred.org/privacy) · [Security and data flows](https://qred.org/security) ·
[Terms](https://qred.org/terms) · [Data deletion](https://qred.org/data-deletion)

## Developer orientation

Start with the [documentation map](docs/README.md) and [contributor instructions](AGENTS.md).

### Run the demo

Follow the [development quick start](docs/QUICK_START.md#start-the-frontend).

### Run tests

See [test commands](docs/QUICK_START.md#run-tests), [requirements and evidence](docs/requirements-traceability.json)
and the [physical benchmark](docs/PHYSICAL_PRINT_BENCHMARK.md).

### Deploy to Cloudflare

[Deploy the app](docs/DEPLOYMENT.md) · [Configure accounts](docs/ACCOUNT_ATTESTATION.md) ·
[Independent registry deployments](docs/REGISTRY_ADMIN.md) · [Check the live site](docs/LIVE_DEPLOYMENT_CHECKS.md)

## Status

QRed is experimental. Test your printer and camera before relying on it.
The [format](TECHNICAL_SPECIFICATION.md) can change. Refresh cached verifiers
and re-seal documents that use retired hidden-padding QR images.
See the [NAPHSIS assessment](docs/NAPHSIS.md) for interoperability limits.

## License

The reference implementation is source-available under the
[PolyForm Noncommercial License 1.0.0](LICENSE). It is not OSI-approved open source.
Earlier Apache grants and third-party licenses still apply. Contact the
maintainer about commercial use. See [licensing and compatibility](docs/LICENSING_AND_COMPATIBILITY.md)
for patent and conformance limits.

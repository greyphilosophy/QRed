# Browser cryptography evaluation

**QRed has no FIPS 140-3 validation.** This local build evaluates one way to
use a Level 1 module for browser-only Ed25519 PDF signing and verification.
Use fictional documents and disposable keys. Keep this build off public
sites and separate from production origins, browser profiles and caches.

## What the certificate covers

NIST lists the Go Cryptographic Module under
[CMVP certificate 5247](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5247).
The [security policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5247.pdf)
covers WebAssembly for v1.0.1. Table 3 lists Safari 26 on macOS 26 and
Chrome 150, Edge 148 and Firefox 152 on Windows 11 with specific hardware.
A headless Chromium test on Linux exercises the integration only. Do not
install an obsolete browser to match a table entry.

| Service | In this evaluation | Evidence still needed for deployment |
| --- | --- | --- |
| Ed25519 generation and importing a 32-byte seed | Check the indicator for generation or derivation. Keep the existing QRed key format. | Document entropy, key origin, handling and authorized import. Certificate 5247 gives no minimum strength assurance for generated or externally loaded keys. |
| Page seals and final PDF receipts | Sign and immediately verify each new signature. Verify v3 records, including records carried in v5 bundles. Hash signed inputs, key references and final PDF bytes with SHA-256. | Confirm the build, service mapping, key entry and output, and actual operating environment. |
| ML-DSA and issuer registry | Block ML-DSA and skip registry sync. Account signing and automatic default-key lookup are also off. | Obtain evidence for ML-DSA generation, import, signing and verification in a covered browser environment. Check registry authentication separately. |

[FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) defines ML-DSA.
[Certificate 5581](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5581)
lists ML-DSA, but its [security policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5581.pdf)
does not list WebAssembly. Bringing a key still requires a working module
for signing and verification. The [regular ML-DSA settings](COMPACT_SEALS_V3.md#browser-ml-dsa-providers)
are independent of this evaluation.

## Build and run the checks

Use the [development prerequisites](DEVELOPMENT.md) and a reviewed copy of
the [Geomys Wasm toolchain](https://geomys.org/fips140-wasm). The
[examined revision](https://github.com/geomys/go/blob/6e72b6add272ab1062a39d73026dd81ab87e2c94/.github/README.md)
identifies its intended audience as a Geomys customer. Obtain confirmation of
support before relying on it. Stock Go and the newer ML-DSA module cannot
substitute for this toolchain. Keep it outside QRed.

1. Build the specified toolchain with its documented bootstrap procedure.
   Set `QRED_GEOMYS_ROOT` to the absolute path of that Go tree.
2. From a clean QRed checkout, install the pinned dependencies and prepare the
   standard static assets. Run these commands from the repository root.

```sh
npm --prefix frontend ci
npm --prefix frontend run prebuild
node frontend/scripts/level1/build.mjs
python frontend/scripts/level1/check.py
```

The [build](../frontend/scripts/level1/build.mjs) checks the archive digest
against section 11.1, pins the Wasm runtime digest, checks the toolchain
version and inspects the binary settings. It adds a separate caller via
a build overlay to access Go's internal service indicator API. The overlay
replaces no existing file. The frozen module archive remains unchanged.

The [offline check](../frontend/scripts/level1/check.py) serves only the
evaluation site on loopback. After preparation it disconnects Chromium.
It generates a disposable pair, saves and reopens the private key, seals a
PDF, supplies the issuer public key and checks the exact file. It then
changes the key and one PDF byte. Separate runs remove the indicator and
damage an in-memory integrity digest while preserving valid Wasm syntax.
A provider failure must stop the operation and later attempts in that page.

Keep `test-artifacts/browser-level1/build.json` and `evidence.json` together.
They identify the source revision, dirty state, artifact hashes, test engine
and service counts. A clean build and passing checks are prerequisites for
review. The local reports are unsigned. Neither report authorizes deployment.
The build places generated files outside `frontend/build` and normal CI
does not download the vendor toolchain.

## Boundary and failure behavior

The cryptographic boundary is the module described by the vendor. QRed,
the browser, the worker bridge and the toolchain are outside it. The
[worker](../frontend/scripts/level1/worker.js) passes the Wasm instance,
module and original bytes to Go. The [caller](../frontend/scripts/level1/main.go)
requires v1.0.1 and enforced mode. It resets and reads the service indicator
on the same goroutine around every service. A worker runs one request.
[Response checks](../frontend/scripts/level1/services.js) require the expected
service sequence and output shape. A validly executed verification can still
return false. No failure retries with another provider.

The browser checks an embedded binary digest with Web Crypto. QRed also
uses a JavaScript public-point check to reject malformed or weak inputs.
These checks cannot authenticate the app delivering them. A replaced site
can replace the checks too. Other credential formats, external trust,
OCR, offline-asset checks, account services and platform security are
outside this assessment. No result establishes identity or validates text
read from a physical page.

Key files remain plaintext. The app clears temporary buffers and terminates
workers. Browser-managed copies, downloads and strings can survive. Keep
keys and documents out of reports. Close the test profile and discard the
test downloads when done.

## Release decision

Leave deployment blocked until the operator can document the following.

1. Ask Geomys to confirm whether certificate 5247 applies to the exact
   toolchain revision, unmodified archive, separate indicator caller,
   single-use worker startup and proposed browser, OS and hardware. Request
   the supported indicator interface and any porting or update restrictions.
   Resolve uncertainties with a CMVP-accredited lab or the accepting agency.
2. Establish a managed environment that enforces that configuration. Record
   source and artifact provenance, protect delivery and cached updates,
   reject unsupported environments and repeat the checks after changes.
   A browser name or user-agent string cannot establish this.
3. Define operator responsibilities for issuing, importing, storing,
   replacing and destroying keys. Map every in-scope security function to
   an approved service. Exclude or separately qualify every other path.
4. Collect the operating instructions, test evidence and signed statements
   required by the relying organization. Follow the
   [CMVP guidance for embedded modules](https://csrc.nist.gov/projects/cryptographic-module-validation-program/faqs).
   Limit any future claim to the supported module, services and configuration.
   Validation of a QRed module in its own right requires a separate CMVP process.

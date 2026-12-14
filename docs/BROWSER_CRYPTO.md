# Browser cryptography evaluation

**QRed has no FIPS 140-3 validation.** These local evaluations keep
cryptography in the browser. Use fictional documents and disposable keys.
Keep evaluation builds separate from production sites, browser profiles and caches.
The [regular ML-DSA policy](COMPACT_SEALS_V3.md#browser-ml-dsa-providers)
has no switch to enable these experiments.

## Paired gesture study

**Security decision.** Give [optional movement](COMPACT_SEALS_V3.md#randomness-and-failures)
zero bits of credit. A tap, a keyboard activation or a perfectly observed
gesture can provide no secret information. Keep the full browser randomness
requirement. An independent mask cannot raise the entropy of an already
uniform 256-bit seed beyond 256 bits.

### Reproduce the comparison

Open [movement.html](../frontend/scripts/entropy/movement.html) locally in
a browser with Web Crypto and raw DEFLATE support. Try two practice drags
or select the original ZIP from the [SapiMouse study](https://www.ms.sapientia.ro/~manyi/sapimouse/sapimouse.html)
by Antal, Fejer and Buza. The page pins the archive digest, works offline,
clears a completed practice pair and has no access to QRed signing keys.
The production build excludes the study. The public study involved mouse
and touchpad tasks outside QRed.

For each of 120 participants take one three-minute and one one-minute
session, choosing the latest file per duration. In each session take
the first completed left-button drag with nondecreasing times and at
least eight drag updates whose first eight stay strictly within 100 CSS
pixels horizontally and 50 vertically of the press. This fits a centered
stroke on the tested 358 × 112 pixel pad. Keep only the signs of the
eight successive horizontal and vertical changes. Ignore timing, distance,
starting position and later updates. Count identical direction sequences
as repeats even when the original events would hash differently.

| Comparison | Repeats | Upper repeat probability | Model lower bound per gesture |
| --- | ---: | ---: | ---: |
| Participants with both drags | 1 / 79 | 9.04% | 1.73 bits |
| Count all 41 missing pairs as repeats | 42 / 120 | 47.07% | 0.54 bits |

In Chromium 151 and 159 we replayed all 158 qualifying paths through
QRed’s actual pad offline at a 390 × 844 viewport. We checked the direction
sequences and independently reconstructed each disposable Ed25519 seed
using the observed event fields and fixed test bytes. This checks the
implementation. Automation supplies no evidence of human unpredictability.

### What the estimate assumes

Assume independently sampled participants and two independent draws
from the same distribution for each participant, with no observation of
the target gesture. For one participant with pattern probabilities pᵢ,
the best one-guess probability is max pᵢ. Its square is at most the
repeat probability Σ pᵢ². Averaging over participants and applying
Cauchy–Schwarz bounds the average one-guess probability by the square
root of the average repeat probability. This allows the guesser to know
the participant’s distribution. For the missing-pair sensitivity check,
assign a guess probability of one to missing pairs.

For k repeats in n pairs, use the [exact binomial upper limit](https://www.itl.nist.gov/div898/software/dataplot/refman2/auxillar/exacbici.htm)
U solving P(X ≤ k | n, U) = 0.005, or one when k = n. The two one-sided
99.5% limits give at least 99% joint coverage under the model for fixed
comparisons. Report −½ log₂ U as a lower bound on average conditional
min-entropy, rounding bits down and probabilities up.

This exploratory analysis reused previously inspected data. Task
differences, participant selection, correlated trials and device changes
can break the assumptions. The limits cannot be transferred to individual
users, touchscreens or actual key strength. Never extrapolate per update.
A QRed-specific estimate needs a new, consented sample with fixed inclusion
rules, repeated trials on representative devices and a defined observer.
[SP 800-90B](https://doi.org/10.6028/NIST.SP.800-90B) requires separate
source characterization, raw samples, restart testing and health tests.
This study cannot qualify the source.

## ML-DSA entropy experiment

**Decision.** Keep ML-DSA blocked in validated-only builds. The verifier
can check public inputs without requesting signing randomness. That result
does not establish compliance with the provider's operating conditions.

[Certificate 5586](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5586)
lists OpenSSL FIPS Provider 3.5.9. Its [security policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5586.pdf)
assigns the application responsibility for an SP 800-90B compliant source
in sections 2.4 and 2.8. Table 3 omits this emulated AArch64 Linux guest.
An approval indicator covers a completed service. It cannot establish
the source of an imported key, entropy quality or platform eligibility.

### Imported keys and FIPS 204

[FIPS 204](https://doi.org/10.6028/NIST.FIPS.204) section 3.6.1 requires an
approved generator for a fresh key seed. It allows other fresh input for
hedged signing. The provider still imposes its own source requirements.
The [NIST PQC FAQ](https://csrc.nist.gov/projects/post-quantum-cryptography/faqs)
allows a seed as a private-key representation across modules. A correct
key-pair check cannot tell whether the generating module used an approved
source. Document the generating module, approved mode, key identity,
authorized export and custody separately. Keep secrets out of audit records.

### What the browser checks

The [exercise](../frontend/scripts/entropy/exercise.js) uses real QRed page
records, a synthetic PDF and the signed issuer list. Each verification
session runs in a new process in the browser. An [external caller](../frontend/scripts/entropy/provider.c)
checks module identity, configuration, integrity, self-tests, imported
key-pair consistency, service indicators and immediate verification of
each new signature. Its [test wrappers](../frontend/scripts/entropy/source.c)
observe entropy and nonce callbacks in the statically linked OpenSSL core.
The separately loaded provider binary is unchanged.

| Mode | Randomness policy | Expected evidence |
| --- | --- | --- |
| Public verification | Deny callbacks. Block import of private keys, signing and key generation. | SHA-256 and ML-DSA verify the page and exact-file receipt. Reject a changed year with recomputed framing, an altered PDF and an invalid issuer-list signature. |
| Imported test seed | Deny callbacks. Select deterministic signing explicitly before use. | Reproduce the signature for fixed inputs. Cross-check the page with Web Crypto. Sign the PDF receipt. |
| Generation and randomized signing controls | Start a fresh process for each operation with the source denied, then separately with guest randomness available. | Denied requests return no new key or signature. Positive controls observe a 384-bit seed request and a 48-byte guest response. These sizes do not measure entropy. |
| Runtime boot | Block the browser random API in a separate context. | The guest fails to start. With the API available, observe one 32-byte request in the page realm during the run. |

Browser fixture generation and cross-checks remain outside the candidate
provider. The test uses Chromium's native ML-DSA support for both. The
verifier imports no signing seed. The check covers the record and receipt
APIs, not camera capture, printed pixels, registry synchronization or all
other application features. The test disconnects after loading its assets.

### Entropy provenance

1. In Chromium 159.0.8154.6, [Blink](https://github.com/chromium/chromium/blob/159.0.8154.6/third_party/blink/renderer/modules/crypto/crypto.cc#L76)
   delegates to [crypto::RandBytes](https://github.com/chromium/chromium/blob/159.0.8154.6/crypto/random.cc#L19).
   The [POSIX implementation](https://github.com/chromium/chromium/blob/159.0.8154.6/base/rand_util_posix.cc#L95-L141)
   uses BoringSSL for this call. Its [generator](https://github.com/google/boringssl/blob/7968531b8f882e3ab4c38fac8d8674231f40442e/crypto/fipsmodule/rand/rand.cc.inc)
   can draw on [Linux system randomness](https://github.com/google/boringssl/blob/7968531b8f882e3ab4c38fac8d8674231f40442e/crypto/rand/urandom.cc).
   The exact build options and hardware source remain unverified.
2. The [WASI adapter](https://github.com/pithings/unkernel/blob/8c60aa6/js/core/wasi.ts#L393)
   passes browser bytes to the [guest kernel](https://github.com/pithings/unkernel/blob/8c60aa6/kernel/patches/linux/wasm-add-the-Wasm-WebAssembly-architecture.patch#L8514-L8523).
   The kernel mixes a boot seed into its own generator. OpenSSL's positive
   controls read guest system randomness through `getentropy`. The test
   counts calls and sizes without recording bytes. It cannot observe all
   workers, OS internals or browser-native key generation.
3. [Web Crypto](https://www.w3.org/TR/webcrypto/#Crypto-method-getRandomValues)
   supplies no minimum entropy guarantee. Establish the actual device
   source, conditioning, health tests, generator chain and failure behavior
   against [SP 800-90B](https://csrc.nist.gov/pubs/sp/800/90/b/final).
   A phone model, an output sample and successful self-tests cannot fill
   that gap. No entropy or private key is sent to a server.

[FIPS 204](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf)
allows deterministic signing and warns about side channels and faults.
Repeating a message can repeat secret-dependent computations. An
immediate signature check can catch incorrect output but cannot exclude
timing leakage, browser co-tenants or faults that leave a valid signature.
Keep that mode confined to test inputs. Before any signing deployment,
document key generation and import, isolation, destruction and resistance
to timing and fault attacks on the exact target.

### Reproduce the ML-DSA checks

Use the [development prerequisites](DEVELOPMENT.md), Chromium with native
ML-DSA, GNU tar and a separate OpenSSL 3.5.9 source tree. The tested
AArch64 cross-build used Debian GCC 14.2.0-19cross1 and glibc 2.41-11cross1.
Set `QRED_TEST_CHROMIUM` to the reviewed Chromium executable to record its
digest. Otherwise the runner uses Playwright’s default browser. Verify the source archive independently. The observed SHA-256
was `603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a`.

1. In that source tree run `./Configure linux-aarch64 enable-fips --cross-compile-prefix=aarch64-linux-gnu-`
   and `make -j8 build_sw providers/fips.so`. Set `OPENSSL_BUILD` to its
   absolute path. This experimental cross-build differs from the documented
   installation procedure in section 11.1.
2. Set `AARCH64_LIB` to the directory with the AArch64 loader, libc and libgcc.
   Set `UNKERNEL_DIST` to the reviewed `dist` directory of
   `unkernel@0.3.0-261211-8c60aa6`. Keep these inputs outside the checkout.
3. From the repository root run the commands below. The [builder](../frontend/scripts/entropy/build.mjs)
   pins the tested provider and runtime digests. On a mismatch investigate
   the input or toolchain before relying on results.

```sh
bash frontend/scripts/entropy/build.sh
timeout 180 python frontend/scripts/entropy/check.py
```

Keep `test-artifacts/browser-entropy/build.json` and `evidence.json`
together. Require a clean revision for review. The [check](../frontend/scripts/entropy/check.py)
serves only loopback and fails on unexpected network use. The reports
are unsigned. Normal builds and CI do not download the guest or toolchain.

### Linux user port assessment

The second test runs the installed x86-64 provider and its original
`fipsmodule.cnf` in the browser. Box64 translates x86-64 code in the
AArch64 guest. The first test above uses a separate cross-build.
Each test checks the same services under denied and available sources.

[CMVP Management Manual v2.8](https://csrc.nist.gov/projects/cryptographic-module-validation-program/cmvp-fips-140-3-management-manual)
section 7.9.2 permits a user to affirm a Level 1 port under conditions.
Footnote 5 requires any recompilation to follow the policy's specific
methods unchanged. CMVP gives no assurance for operation or generated
key strength on an unlisted environment. Section 7.9.1 addresses vendor
porting separately. A user's assessment cannot extend certificate 5586
to every visitor to a public QRed deployment.

| Condition | Evidence and remaining gap |
| --- | --- |
| Module identity | The builder compares the compiled and installed provider byte for byte and pins its digest. The guest checks that digest, the installed MAC, version, self-tests and service indicators. Preserve source provenance and the exact toolchain. |
| Installation | The native test used Debian 13 x86-64, GCC 14.2.0, the release archive above, the section 11.1 Linux build commands and a temporary staging directory. The guest uses a relocated installation. Table 3 does not list this build and no policy determination covers the staging or relocation. |
| Compatible operating system and processor | The observed Linux 7.3.8+ guest uses a Wasm kernel, emulated AArch64 CPU, Box64 translation and wrapped system libraries. Passing test cases alone cannot establish general-purpose processor or OS compatibility, isolation or equivalent failure handling. |
| Service scope | The test uses public verification and disposable imported seeds. Browser randomness still boots the guest. Source qualification, imported-key provenance, side-channel resistance and applicable deployment rules remain unresolved. Keep the provider disabled. |

To reproduce, use a fresh source tree and the same `UNKERNEL_DIST`,
`AARCH64_LIB` and browser as above. Set `OPENSSL_BUILD` to the absolute
path of the native source tree and `OPENSSL_STAGE` to an empty absolute
staging path outside it. Set `BOX64` to the arm64 executable from Debian
`box64` 0.3.4+dfsg-1. Extract the arm64 `util-linux` and `libsmartcols1`
packages at 2.41.5-0+deb13u1 to the same `UTIL_LINUX` directory for
Box64's CPU query. Keep all dependencies outside the repository.

```sh
(
  cd "$OPENSSL_BUILD" || exit 1
  ./Configure enable-fips && make && make install DESTDIR="$OPENSSL_STAGE"
) && bash frontend/scripts/entropy/build.sh x64 &&
timeout 650 python frontend/scripts/entropy/check.py x64
```

Retain both JSON reports in `test-artifacts/browser-entropy-x64/`. The
guest checks the original installation with `fipsinstall -pedantic -verify`.
The builder checks the native installation and pins the helper and installation digests.
No provider, emulator or guest image ships with QRed.

## Ed25519 evaluation

### What the Go certificate covers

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

### Build and run the Ed25519 checks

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

### Single-file offline verifier

Use this separate review build to check public data without a server, a
service worker or a prior site visit. It contains no signing interface.
It does not change the application at qred.org or the validated-only ML-DSA
policy. The browser still needs Web Crypto, WebAssembly and local blob workers.

1. Confirm the release digest through a trusted channel. Extract the evidence
   archive. Open `Start-here.html` for the input pairs and expected results.
2. Disconnect, open `QRed-Offline-Verifier.html` in a fresh browser profile and
   wait for **Ready offline**. Use only the fictional examples for evaluation.
   Never select a private key. Raw public keys and private seeds look alike.
3. Choose a check. For signatures, select the matching Ed25519 public key
   text file. The **SHA-256 file digest** option accepts an optional 64-digit
   hexadecimal reference. A digest does not identify a signer.
4. Open **Module and startup evidence** and choose **Save startup report**.
   Retain it with the device worksheet. A stopped verifier requires a fresh,
   independently checked copy and environment review. An invalid signature
   or input applies only to the current check.

| Check | What the verifier checks | Limits |
| --- | --- | --- |
| QRed PDF receipt | Canonical final receipt placement, key reference and Ed25519 signature over the header and SHA-256 of the reconstructed PDF bytes | Local v3, up to 32 MiB. No QR discovery, page authentication or page-count check. Use the main verifier for its full exact-file decision. |
| QRed seal or bundle | One complete v3 record, or every v3 signature in one v5 bundle plus its ordered document root for multiple pages. A lone page of a longer document has a partial result. | UTF-8 file up to 18 MiB, one decoded URL or fragment per line. Up to 4,096 fragments and 64 bundled pages. Existing QR, decompression and envelope limits still apply. |
| Detached Ed25519 signature | Pure Ed25519 over the complete input bytes with a separate 64-byte signature in Base64 or Base64URL | Up to 8 MiB. No Ed25519ph, context or algorithm negotiation. |
| SHA-256 file digest | Every byte in the file, including any receipt | Up to 32 MiB. Obtain any reference digest independently. |

Compare the displayed public key fingerprint against an independent
source. This verifier performs no issuer lookup,
authorization, revocation, OCR or visual comparison. No private operation,
ML-DSA, registry, account or fallback provider is available. The caller in
[verifyonly.go](../frontend/scripts/level1/verifyonly.go) rejects private
requests even at the worker boundary. This is an application restriction.
The vendor module stays intact.

#### Reproduce the evidence package

Use the toolchain, dependencies and clean checkout from
[the Ed25519 build procedure](#build-and-run-the-ed25519-checks).
Run that procedure first. It produces the fictional signed PDF, public
key and actual page seal transport. The private key stays in the disposable
test profile and temporary directory. The standalone browser tests create
other fictional records with a separate non-exportable browser key.

Set `QRED_GEOMYS_SOURCE` to the reviewed
[toolchain source archive](https://codeload.github.com/geomys/go/tar.gz/6e72b6add272ab1062a39d73026dd81ab87e2c94).
The [source check](../frontend/scripts/level1/offline/source.py) pins that
archive and compares its regular files with the installed tree. It also
compares the Go-selected module directory with the complete frozen ZIP
before forcing a fresh compile. Toolchain comparison is optional for local
development and required for packaging. Investigate differences before use.

```sh
node frontend/scripts/level1/build.mjs --offline
python frontend/scripts/level1/offline/check.py --fixtures
python frontend/scripts/level1/offline/check.py --engine firefox
python frontend/scripts/level1/offline/check.py --engine webkit
python frontend/scripts/level1/offline/package.py
```

The scripts automate development and evidence collection. The verifier
and review guide run directly in the browser. The first test creates
examples and invalidates earlier runs. Repeat without `--fixtures` for
other installed Playwright engines or versions. Packaging requires at
least one run with offline emulation. Record only engines actually tested.
WebKit uses file-only request routing because its Playwright offline mode
can block local file navigation.

The [browser test](../frontend/scripts/level1/offline/check.py) covers
[RFC 8032 §7.1](https://www.rfc-editor.org/rfc/rfc8032#section-7.1),
the SHA-256 digest of `abc`, tampering, incomplete records, stale state,
malformed keys and injected provider faults. The
[packager](../frontend/scripts/level1/offline/package.py) checks the source
revision, example and verifier digests and test outcomes. It rebuilds and
requires identical verifier bytes and metadata. It includes only public
fixtures and reports in `test-artifacts/level1-offline/QRed-Level1-Evidence.zip`.

Reports, timestamps and checksums are unsigned. A substituted package could
replace them together. Authenticate the package independently, confirm the
certificate and toolchain scope, and assess the actual browser, OS and
hardware under the applicable porting rules. A successful startup report
does not establish a covered operating environment or a QRed validation.

### Go boundary and failure behavior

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

1. Document the certificate, toolchain, unmodified module, caller,
   indicator interface, startup and supported browser, OS and hardware.
   Evaluate porting and update restrictions for the actual deployment.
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

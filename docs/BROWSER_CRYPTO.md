# Browser cryptography evaluation

**QRed has no FIPS 140-3 validation.** These local evaluations keep
cryptography in the browser. Use fictional documents and disposable keys.
Use separate browser profiles for trials. The [restricted session](#restricted-session-in-the-app)
runs in the regular interface. Keep standalone experiments on isolated origins.
The [regular ML-DSA policy](COMPACT_SEALS_V3.md#browser-ml-dsa-providers)
is independent of this choice.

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
No OpenSSL provider, emulator or guest image ships with QRed.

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
| Account verification | Check v4 page and receipt signatures offline with the installed authority pin. | [Account issuance](ACCOUNT_ATTESTATION.md#restricted-verification-and-signing-boundary) stays disabled. The original signer’s validation coverage is unestablished. |
| Issuer registry | Verify a [separate Ed25519 proof](TRUSTED_ISSUERS.md#restricted-registry-authentication) for the same release bytes, without sync. | Provision an independently authorized pin and signature. Enforce release and version floors. |
| ML-DSA | Keep ML-DSA-44 and ML-DSA-65 optional for standard signing. Block both in restricted sessions. | Obtain evidence for ML-DSA generation, import, signing and verification in a covered browser environment. |

[FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) defines ML-DSA.
[Certificate 5581](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5581)
lists ML-DSA, but its [security policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5581.pdf)
does not list WebAssembly. Bringing a key still requires a working module
for signing and verification. The [regular ML-DSA settings](COMPACT_SEALS_V3.md#browser-ml-dsa-providers)
are independent of this evaluation.

### Restricted session in the app

Camera, File and the standalone browser verifier use the public Go caller
automatically. The app caches its worker and Wasm for offline use. Each
verification context starts the module on its first supported operation.
It checks the release digests, startup vectors and service indicators.
A failed check stops that provider until reload. It cannot authorize a
fallback or establish whether a document changed.

| Entry | Verification | Other operations |
| --- | --- | --- |
| Ordinary app | Ed25519 QRed signatures and SHA-256 document checks use Go. | Keep ordinary signing, account issuance, other credential formats, saved keys, registry sync and optional online key lookup. |
| `?crypto=verify` | Evaluate the public caller with installed trust pins. | Disable signing, key creation and derivation. |
| `?crypto=restricted` | Evaluate the combined caller with installed trust pins. | Also permit local Ed25519 signing with disposable test keys. |

Use a separate tab for either evaluation URL. The ordinary interface has
no mode selector. The evaluations restrict issuer sources and services so
an operator can collect evidence for a defined scope. The ordinary app
does not use the Go caller for key generation, issuance self-checks or
ML-DSA signatures. Node tools use their existing independent provider.

The verification-only path uses the same checks on every device. It
requires a secure context, WebAssembly, workers and Web Crypto. Service
workers and cache storage support offline reloads. No device allowlist,
browser fingerprint, hardware questionnaire or enrollment is required.
The [verification build](../frontend/src/restricted/verification.json) uses
the same Go module, runtime and worker as the signing evaluation. Its
[caller](../frontend/scripts/level1/verifyonly.go) omits private operations.
After the known-answer tests, the module rechecks both asset hashes.
The session stops on missing evidence. Verifiers need no signing entropy
source. The Go runtime may still require browser randomness during startup.

For testing, open `/?crypto=verify` or `/?crypto=restricted` and confirm the
evaluation banner. Use fictional documents and disposable keys. Saved
private keys are unencrypted. **Module details** shows the version, release
digest and issuer list status. **Deployment evidence → Save evidence report**
saves an unsigned JSON report. Review it before sharing. Only the signing
evaluation includes checklist responses. Save your work before leaving.

The [single-file offline verifier](#single-file-offline-verifier) checks
a PDF receipt without checking its page seals. The [managed browser review](#operator-procedure-and-recovery)
checks both. Follow the [offline release workflow](#offline-release-workflow)
to authenticate the launcher. Keep release keys off the verification device.

For a verification-only installation, set
`VITE_QRED_CRYPTO_PROFILE=verify` at build time. This excludes the
signing-capable Wasm asset and blocks attempts to change modes. Use
`VITE_QRED_CRYPTO_PROFILE=restricted` to lock the signing evaluation instead. For Pages, use the same environment
setting with `npm --prefix frontend run build:pages`. The dedicated Pages
build omits the account Worker and API route configuration. Confirm that
the origin has no separate signing service. The legacy verifier redirects to the
restricted checker. Unknown settings and ambiguous crypto parameters stop
startup. A URL choice alone cannot enforce a deployment policy.

1. On a secure origin, start restricted QRed. The app checks the length and
   SHA-256 of the Wasm and its worker against the [release values](../frontend/src/restricted/pins.json).
   It runs SHA-256 and positive and negative Ed25519 verification checks
   before opening the interface. The photo worker checks the same profile.
2. Select **Prepare offline checking** in that session. QRed checks the
   cached bytes and saves the restricted entry point. Bookmark the restricted
   URL. Repeat preparation after an update or cache eviction. A reload first
   attempts to retrieve the app shell, then uses its cached copy offline.
3. Use the issuer’s independently obtained public key. The verification
   session rejects labeled private files before reading them. An unlabeled
   32-byte value can only be processed as a public key.
   Check local and account Ed25519 records and their PDF receipts. Supply
   the public key for local seals. The app selects the bundled authority
   key for account seals. It recomputes the ordered document root using
   the signed format, including the 128-bit prefix for multi-page v4.
   Account issuance, ML-DSA, other credentials, registry sync, saved keys,
   issuer lookups and movement input are unavailable.
4. Missing module evidence stops the session. Reload a verified installation
   before retrying. A wrong issuer key or altered signature is a document
   result and does not switch providers.

Browser Web Crypto checks the downloaded assets. JavaScript checks input
encodings and screens invalid Ed25519 points. QRed delegates document
hashes and signature verification to the Go caller. Only the signing
evaluation delegates key generation, public key derivation and signing. It checks the version, enforced mode and service indicators
on every response. These checks cannot authenticate an origin that replaces
both the program and its pins. They cannot attest to device eligibility,
browser entropy, imported key provenance, host memory or secure erasure.
The session does not implement the separate managed release approval process.

#### Operating environment and evidence package

Open **Module details → Deployment evidence**. The verification-only
report records the actual services, asset checks and counters. It omits
user agent screening and operator questions. The signing evaluation retains
a separate optional checklist. Neither path infers deployment approval.

For a FIPS claim, compare the installation
with the security policy and independently authenticated inventory.
The browser can screen a browser family, major version and OS family.
It cannot distinguish Windows 10 from 11 via a reduced user agent, prove
a hardware model or attest to the actual installed build.

| Review path | Evidence to retain |
| --- | --- |
| Security policy Table 3 | Match the precise browser, OS, Wasm engine, CPU and device to the table. Record full patched versions and installation controls. Confirm the active certificate and applicable caveats at deployment. |
| Level 1 user port | Under [CMVP Management Manual §7.9.2](https://csrc.nist.gov/projects/cryptographic-module-validation-program/cmvp-fips-140-3-management-manual), document general-purpose hardware and a listed or compatible OS. Compare the engine, isolation and required services. Keep the module unchanged. Follow the exact recompilation instructions in policy §11.1 under footnote 5. Record the deploying user’s assessment and decision separately. CMVP gives no assurance for an unlisted environment or its generated keys. |
| Unknown or unmanaged device | Leave the review incomplete. A successful test, a browser string or a completed checklist cannot extend the certificate to all visitors. |

Select **Save evidence report**. The unsigned JSON records the embedded
revision when available, profile lock, pinned components, startup checks,
main-tab approved request counts, service scope, issuer list status and
operator responses when applicable. Counts include startup checks and invalid signatures
successfully processed by an approved service. They exclude separate scanner
workers. The export omits filenames, document fingerprints, account data,
raw browser strings, private keys and document public keys.

Keep these additional records for each release and target environment.

- Archive the clean source revision, lockfile, distribution manifest and
  [reproduction results](#reproduce-the-app-provider). Compare the archive,
  worker and Wasm with the policy and reviewed source. Authenticate the
  origin or release separately, including the configured pins and minimum
  release. Use a dedicated locked build and verify updates and offline reloads.
- Map each permitted service to the policy, inputs, outputs and indicator.
  Compare the report with independent observations. Verify rejection of
  corrupt assets, incorrect indicators, wrong keys and altered documents.
  Retain the account and registry test results separately.
- Document who controls imported seeds, their provenance and protection,
  access to plaintext input and downloads, backups, browser storage and
  disposal. Browser memory clearing has limits. The OS and browser entropy
  path needs independent evidence for key generation. User movement earns
  zero credited bits. Keep secret material out of the evidence package.
- Record exceptions, dates and the deployment owner's decision. Keep
  remote account issuance and ML-DSA outside this scope. For a public-key
  check, document trust in the issuer key and the origin of the signature
  separately from the local verification service.

#### Reproduce the app provider

The regular build verifies and unpacks the [bundled files](../frontend/vendor/go/NOTICE.txt)
without downloading a compiler. To reproduce them, use the reviewed toolchain
below, set `QRED_GEOMYS_SOURCE` to the matching source archive, and run
the following from a clean checkout with the pinned dependencies installed.

```sh
node frontend/scripts/level1/build.mjs --app
npm --prefix frontend run build
gzip -dc frontend/vendor/go/qred.wasm.gz | cmp - test-artifacts/level1-app/services.wasm
cmp frontend/build/assets/qred-go-*.js test-artifacts/level1-app/worker.js
cmp frontend/vendor/go/NOTICE.txt test-artifacts/level1-app/NOTICE.txt
node frontend/scripts/level1/build.mjs --offline
gzip -dc frontend/vendor/go/verify.wasm.gz | cmp - test-artifacts/level1-offline/services.wasm
python frontend/scripts/level1/check.py --app
VITE_QRED_CRYPTO_PROFILE=verify npm --prefix frontend run build:pages
python frontend/scripts/level1/check.py --app --verify
```

The first browser run creates a fictional signed PDF and public key for
the dedicated build check. Keep both runs together. The second run writes
`test-artifacts/level1-app/verification.json`. It tests the mode lock, absence
of account routes, offline reload, original and altered files, wrong key,
asset integrity, service indicators and rejection of private requests at
the Wasm boundary. Rebuild without the flag for ordinary deployments.

Retain `test-artifacts/level1-app/build.json` and
`test-artifacts/level1-app/evidence.json` with the comparison results
and browser log. The test hashes the sorted deployment file manifest and
checks the embedded commit against `build-info.json`. For a dedicated signing evaluation build
use `python frontend/scripts/level1/check.py --app --locked` and archive
the output separately before testing another build.
Run `python -m pytest -q tests/test_account_stateless.py`
with synthetic providers for account coverage. The desktop cases verify
each signed three-page collection and receipt in separate offline Go tabs for both profiles.
These tests exercise protocol records directly and skip optical capture. The test damages both assets independently, removes a
service indicator, corrupts the integrity record, reloads offline, exercises
the scanner and checks a generated, saved and reopened test key against
original and altered files. It also supplies a different issuer key.
A passing result demonstrates browser integration only.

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

### Managed browser review

Use this isolated build to evaluate the actual QRed PDF scan and receipt
workflow with the public-only Go caller. Keep **Evaluation** visible. It
does not enable a mode on qred.org. Use only fictional data, an isolated
profile and disposable evaluation keys.

**QRed PDF and page seals** replaces the receipt-only option here. It
uses [QRed's PDF controller](../frontend/src/verifier/pdfFileCheck.js),
an embedded PDF.js worker and the QR reader. It requires an unchanged
v3 receipt, a matching physical page count, every signed page record, the
ordered document root and the supplied Ed25519 public key. The limits
are 32 MiB and 64 final pages, including seal sheets. An incomplete scan
cannot confirm the file. The other three public checks retain the
[limits above](#single-file-offline-verifier). There is no signing,
ML-DSA, account, OCR, registry, issuer lookup or network fallback.
An exact match leaves authorization and visible content for separate review.

#### Operating environment decision

Record the hardware model, processor, OS build, browser build and Wasm
engine from controlled inventory. Check certificate status, the
[Go security policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5247.pdf)
and local risk acceptance on each change. Table 3 lists these v1.0.1
WebAssembly environments.

| Browser | Engine | OS | Hardware field in review profile |
| --- | --- | --- | --- |
| Safari 26 | JavaScriptCore | macOS 26 | `MacBook Air (M2, 2022)` |
| Chrome 150 or Edge 148 | V8 | Windows 11 | `Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4` |
| Firefox 152 | SpiderMonkey | Windows 11 | `Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4` |

Select one basis for a review. None approves deployment.

- `lab` records a development exercise. The automated Linux run uses this basis.
- `table3-candidate` requires one complete row. Verify the actual installation
  and all applicable policy conditions separately. Keep browsers patched.
- `port-candidate` requires a separate written assessment. Under the
  [CMVP Management Manual §7.9.2 and footnote 5](https://csrc.nist.gov/csrc/media/Projects/cryptographic-module-validation-program/documents/fips%20140-3/FIPS-140-3-CMVP%20Management%20Manual.pdf),
  document the unchanged module, permitted recompilation procedure, general
  purpose platform, OS compatibility, Wasm runtime, service behavior and
  acceptance by the relying organization. Resolve any uncertainty before
  use. CMVP offers no assurance for operation on an unlisted configuration.

The [profile check](../frontend/scripts/level1/managed/policy.js) can
reject a wrong browser family, major version, OS family or time window.
User-agent strings can be reduced or spoofed. They cannot attest hardware,
OS version, engine or clock integrity. Control installation, system time,
profile access and updates outside the page. A failed check never switches
to a more permissive profile.

#### Offline release workflow

This is a browser-only rehearsal. Use separate offline profiles and disposable
keys. Authenticate the tools and the independent build record before opening
them. Never use an authority or installer obtained solely from the package
it is meant to authenticate. A compromised origin can change both code and
instructions.

| Role | Local file | Output |
| --- | --- | --- |
| Key custodian and release reviewer | `QRed-Authority.html` | Protected key, public key, signatures and current administrator record |
| Builder | `QRed-Prepare.html` | Unsigned launcher, request and derived build metadata |
| Device administrator | `QRed-Install.html` | An exact copy of the checked launcher |
| Verifier | `QRed-Review.html` | Signature results and optional startup report |
| Environment reviewer | `QRed-Environment.html` | Unsigned worksheet with explicit gaps and no deployment authority |

**Create or bring a release key.** In the offline authority choose
**Create a release key** or **Protect an existing release key**. For import,
use a dedicated 32-byte Ed25519 seed and its matching public key in separate
Base64URL text files. Never use a document key. Choose **Prepare encrypted
key**. Save `release-key.qkey` and `release-public.txt`. Use **Show secret
unlock code** to record the random code in separate controlled storage
before clearing the session. The page removes it after five minutes.
Anyone with both secrets can issue releases. The original seed file, if
used, still requires protection. Test recovery on a second isolated profile
before relying on a backup. Record authorized custodians, purpose, issue and
retirement dates and a recovery owner outside QRed.

**Prepare the release.** Supply the builder only with the public key file.
Open the preparer and select the trusted `QRed-Template.txt`, its independent
`build.json` and `release-public.txt`. Choose the review basis and target.
Use a nonpersonal reference, a higher number from the authority's register
and a short validity interval. Confirm the UTC preview. Choose **Prepare
release** and save all three unsigned outputs separately. Profile changes
use the same checked template and PDF component. Code changes require
another reviewed build.

**Authorize exact bytes.** On the signing device choose **Review a release**.
Use the original independent build record and template, the last issued
number from the external register, the prepared request and launcher, and
the approved `QRed-PDF.qred`. Choose **Compare release files**. Check the
displayed target, expiry, source and fingerprints. The authority reconstructs
the expected launcher and request and requires byte equality before it
accepts an encrypted key. Select that file and enter its unlock code.
Choose **Sign this release**. Stop on missing evidence, discrepancies or
unavailable storage.

- Keep both raw signatures with their corresponding release files.
  `approval.sig` covers the exact canonical `QRed-Release.txt` bytes including
  both line feeds. `distribution.sig` covers `QRed-Distribution.txt`. The
  [distribution statement](../frontend/scripts/level1/managed/statement.js)
  binds the release key fingerprint, sequence, expiry and SHA-256 digests of
  the request, approval signature, complete HTML launcher and PDF component.
- Update the external register and distribute `record.json` separately
  through an independently authenticated channel. Its `keyId`, `minimum`
  and `statementHash` select the authorized key, sequence floor and exact
  distribution. An old valid signature cannot prove freshness.
- **Clear session** and close the profile. Keep secrets, backups and private
  signing tools off the verifier. Never include the unlock code or protected
  key in evidence. Use a new authority and replace the trust record after
  loss or compromise.

**Install without executing unverified HTML.** Open the independently pinned
installer first. Choose the current administrator record, unopened launcher,
PDF component, request and both signatures. Choose **Verify release files**.
The checker requires the expected Wasm digest, signatures, release pins,
browser family and major version, OS family, time window and release history.
It commits both sequence records in one local transaction. Choose **Save
checked launcher** only after verification. Lock that copy against replacement.
Use the [operator procedure](#operator-procedure-and-recovery) with the
checked launcher, component and `approval.sig`. A person can bypass a
standalone checker by opening untrusted HTML directly. Restrict executable
files and distribution channels administratively.

**Record the environment.** On the target, save the startup report. Open
the worksheet with the request, distribution statement and startup report.
Enter the three pins from the trusted administrator record and independently
observed device inventory. Check only statements you can substantiate.
Choose **Save review JSON**. Keep the separate inventory and acceptance
record. The worksheet compares metadata and fingerprints using Web Crypto.
It cannot authenticate the startup report, inspect hardware, verify the
operator's assertions or grant approval. A laboratory run stays lab-only.

#### Key protection and service scope

The [authority caller](../frontend/scripts/level1/release.go) is compiled
separately with the release build tag. It generates or imports Ed25519
keys, uses a fresh 256-bit AES key for each protected file, and immediately
decrypts and checks each new file. The 43-character Base64URL unlock code
encodes that raw AES key. No human password or entropy cache is involved.
The 100-byte file contains the ASCII marker `QRedKey1`, the 32-byte public
key, a 12-byte module-generated nonce, 32 encrypted seed bytes and a 16-byte
authentication tag. AES-GCM authenticates the first 40 bytes as additional
data. One wrapping key protects one seed. Imported seeds are compared with
a separately supplied public key. Each signature is immediately verified.
Missing service indicators or unusable randomness stop the operation.

The browser never needs to send signing material to the builder or verifier.
The public-only Wasm caller excludes the authority and ordinary private
services. The authority checks its own service indicators. A successful
indicator cannot establish randomness quality, authorization, secure
storage or erasure. Review the Go security policy §§2.7–2.9 and 9, source
of randomness, key-entry and output paths, and the actual operating
environment separately. The protected file format and browser application
have no independent validation.

#### Reproduce the release tests

Follow the [Ed25519 procedure](#build-and-run-the-ed25519-checks), set
`QRED_GEOMYS_SOURCE` as in the [evidence procedure](#reproduce-the-evidence-package)
and run the following from the repository root. These are developer checks.
The operator workflow above runs from local files without a server.

```sh
node frontend/scripts/level1/build.mjs --offline
node frontend/scripts/level1/build.mjs --authority
python frontend/scripts/level1/managed/check.py
python frontend/scripts/level1/prepare/check.py
python frontend/scripts/level1/distribution/check.py
python frontend/scripts/level1/environment/check.py
python frontend/scripts/level1/authority/check.py
python frontend/scripts/level1/managed/package.py
```

The managed test issues two independently signed fictional builds in
`test-artifacts/level1-managed-test`. The authority test creates its own
temporary key and runs preparation, signing, installation and actual PDF
verification in three isolated browser profiles. Other results appear
under `test-artifacts/level1-*`. Packaging checks one clean revision and
writes `test-artifacts/QRed-Release-Kit.zip`. Extract it and open
`Start-here.html`. These manual tests require the reviewed
toolchain. Ordinary CI includes the service, target and worksheet unit tests.

For an independent base build, supply a public profile outside the checkout.
Replace the placeholder with the unpadded Base64URL public key. Use UTC epoch
milliseconds with inclusive issuance and exclusive expiry.

```json
{
  "basis": "table3-candidate", "browser": "Chrome", "major": 150,
  "system": "Windows", "systemVersion": "11",
  "hardware": "Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4",
  "review": "EXAMPLE-01", "releaseKey": "REPLACE_WITH_PUBLIC_KEY",
  "sequence": 1, "issued": 1801353600000, "expires": 1801440000000
}
```

Set `QRED_REVIEW_PROFILE` to the absolute profile path and run
`node frontend/scripts/level1/build.mjs --managed`. Candidate builds require
a clean checkout and the reviewed toolchain archive. Inspect
`test-artifacts/level1-managed/build.json`. Compare source, lockfile, module,
runtime, worker and compiler digests. Reproduce the launcher and component
independently. Confirm the caller overlay and build procedure satisfy the
module policy. Resolve differences before use.

#### Operator procedure and recovery

1. Confirm the current launcher, release number, key fingerprint, review
   reference, clock and target against the administrator's record. Stop on
   any discrepancy. Open the pinned local HTML offline. Choose **QRed PDF
   component** and **Release approval signature**, then **Verify release**.
   The launcher verifies the signed request and exact component digest with
   the Go caller before executing the component. Script hashes and a
   connection-blocking content policy restrict execution.
2. Wait for **Ready offline** and **Release signature verified**. Select
   a separately authenticated issuer public key and the fictional PDF.
   Choose **Check signature**. Check the displayed key fingerprint. Use
   **Clear** between documents. **Save startup report** includes public
   release identifiers and the declared target. It excludes input documents,
   issuer keys and results. Store no private data in review fields.
3. An invalid document or wrong key leaves the document unconfirmed.
   A service, startup, release or storage failure stops the session. Close
   the page, quarantine the distribution, record the build and failure
   stage and contact the administrator. Restore only an independently
   authenticated current installation. Avoid saving screenshots or inputs.
4. The launcher stores a release-key fingerprint, highest accepted sequence
   and signed-request fingerprint in IndexedDB. It rejects an older or
   conflicting release in the same storage context and rechecks the record
   before and after use. A new profile, changed file origin, cleared or
   restored storage, tampered clock or replaced launcher can defeat local
   history. Reprovision from the external minimum sequence in these cases.
   Never clear storage to authorize a rollback.
5. Remove superseded launchers and close old sessions. To restore earlier
   code, review it again and issue a higher sequence. On key compromise,
   suspend use, revoke the key through the independent channel, replace
   the launcher and trust anchor, assess affected checks and repeat them
   with reviewed material. Offline copies cannot learn of revocation until
   an update reaches them. Stop at expiry or sooner if freshness is uncertain.
   Repeat acceptance after browser, OS, hardware, module, build or policy
   changes. Destroy disposable keys and test downloads after review.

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

Ordinary document key files remain plaintext. The app clears temporary buffers and terminates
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

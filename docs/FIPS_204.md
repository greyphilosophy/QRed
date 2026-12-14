# Browser ML-DSA conformance evidence

QRed uses pure [ML-DSA under FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)
with an empty context for [v7 and v6 seals](COMPACT_SEALS_V3.md) and
ML-DSA-65 for the [signed registry](TRUSTED_ISSUERS.md).
**QRed has no FIPS 140-3 validation.** These checks provide engineering
evidence for the algorithms. Only the vendor module, approved services and
operating environments covered by its security policy can support a deployment
claim. See the [CMVP guidance](https://csrc.nist.gov/projects/cryptographic-module-validation-program/faqs).

## Results on 14 December 2026

Each Linux browser engine passed all 140 selected NIST cases. The same engines
passed the two-way seal checks and verified the repository registry signature.

| Offline worker | Chromium 151.0.7922.34 | Firefox 153.0 | WebKit 26.5 |
| --- | --- | --- | --- |
| QRed and independent Go ML-DSA | Pass | Pass | Pass |
| Geomys v1.0.1, Ed25519 and SHA-256 experiment | Pass | Pass | Pass |
| Go module v1.26.0, strict ML-DSA experiment | Startup refused | Startup refused | Startup refused |

These are Playwright engine runs. Desktop Safari, mobile browsers, camera
recovery, printed pixels and OCR were outside this experiment. Passing a
signature check says nothing about the issuer's authority or the agreement
of visible text with signed content.

## What the checks exercise

The [loader](../frontend/scripts/browserCrypto/vectors.mjs) pins six SHA-256
digests from one [NIST ACVP-Server revision](https://github.com/usnistgov/ACVP-Server/tree/c719d09ba78c58c8a2083f0967c23fafb2e088bc/gen-val/json-files).
It pairs each prompt with the published result by group and case ID.
The following group numbers apply within each respective mode.

| NIST sample | ML-DSA-44 | ML-DSA-65 | Cases per algorithm |
| --- | --- | --- | ---: |
| Key generation | 1 | 2 | 25 |
| Deterministic signature | 1 | 3 | 15 |
| Signature with supplied randomness | 13 | 15 | 15 |
| Verification | 1 | 3 | 3 valid, 12 invalid |

The [worker](../frontend/scripts/browserCrypto/checks.js) checks the locked
Noble implementation's public and expanded secret key bytes, exact signature
bytes and verification decisions. It covers the external pure interface,
including NIST's empty and nonempty contexts. HashML-DSA, internal interfaces
and ML-DSA-87 are outside QRed's profile. Only these public samples use
controlled signing randomness. Go independently derives each public key from
its seed and verifies all 60 generated signatures and all 30 verification cases.

The application checks use QRed's labeled key derivation, fresh disposable
key pairs, ordinary randomized signing, framing and verification. Go and QRed
verify each other's signatures over QRed's signed bytes. Both implementations
share QRed's record encoder. The tests change 2017 to 2012 with the original
signature and recompute the transport framing. They exercise wrong keys,
versions, contexts, truncated, extended, zero and corrupted signatures,
invalid hint counts, a changed registry version and a wrong Wasm digest.

## Reproduce the browser run

Use a clean checkout, the [pinned Node release](../.node-version), curl,
Go 1.27.5 and Playwright's browser dependencies. Run from the repository root.

```sh
npm ci --prefix frontend
runner=$(mktemp -d)
npm install --prefix "$runner" --ignore-scripts --no-audit --no-fund playwright@1.62.1
export QRED_PLAYWRIGHT="$runner/node_modules/playwright"
node "$QRED_PLAYWRIGHT/cli.js" install --only-shell chromium firefox webkit
node frontend/scripts/browserCrypto/check.mjs
```

[CI](../.github/workflows/browser-crypto.yml) installs system dependencies
with Playwright's `--with-deps` option. Set `QRED_CHROMIUM` to use a specific
Chromium executable. The first build retrieves public samples and checks
their hashes. A missing or mismatched result fails the run. For a damaged
cache, remove the affected sample from `test-artifacts/browser-crypto/mldsa/`
and rebuild from a trusted checkout.

Node prepares the test inputs and compiles the worker. Go compiles to Wasm.
All key generation, signing and verification execute inside the browser.
The page blocks network connections and loads an embedded worker. Automation
switches the browser offline before sending the inputs. No installed helper,
server, private files or QRed account are needed to run the generated page.
Open `test-artifacts/browser-crypto/mldsa/index.html` and select **Run offline
checks** to repeat it locally. Keep this test build outside deployments.

Use `evidence.json` in the same directory to compare the commit, build
fingerprints, browser versions, module mode, case counts and results. CI
retains this aggregate file only. The report is unsigned. The digest inside
the page detects accidental mismatches. It cannot authenticate a replaced
page. The Go interoperability build explicitly runs with FIPS mode off.

## Evaluate browser module candidates

These manual checks share the offline runner. Each checks the archive hash
in section 11 of its security policy, requests strict mode, checks the
running module identity and stops on failure. They never retry with the
interoperability build. Use the same shell and Playwright setup as above.

* **ML-DSA** — Run `node frontend/scripts/browserCrypto/check.mjs --probe-ml-dsa`
  with stock Go 1.27.5. The [#5581 policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5581.pdf)
  includes ML-DSA. The pinned module compiles but refuses startup on
  `js/wasm`, consistent with [Go's platform limits](https://go.dev/doc/security/fips140).
  Expect a nonzero exit and failed results in `probe/evidence.json`.
* **Ed25519 and SHA-256** — Use the [Geomys toolchain revision](https://github.com/geomys/go/blob/6e72b6add272ab1062a39d73026dd81ab87e2c94/.github/README.md)
  identified through the [#5247 policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5247.pdf).
  The vendor describes this branch as customer-specific. Keep the experiment
  local. Build that revision with `src/make.bash` from its source directory
  using Go 1.27.5 as bootstrap. Put the resulting `bin` first on PATH for
  `node frontend/scripts/browserCrypto/check.mjs --candidate`. The runner
  checks build metadata and supplies the Wasm instance, module and source
  bytes to the vendor runtime. The browser reported version v1.0.1 with
  strict mode enabled. See `geomys/evidence.json`. This module lacks ML-DSA.

Before making a deployment claim, confirm vendor support and redistribution,
match the exact module and operating environment, and establish evidence
for every required service including approved-service indicators, entropy,
key handling, integrity and self-test failures. The probes measure mode and
interoperability only. They leave the production signer, verifier, account
service, trust pins and offline cache unchanged.

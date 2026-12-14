# FIPS 140-3 Level 1 readiness

**Decision on 14 December 2026.** Proceed with a controlled evaluation of offline
QRed record verification. Hold production claims. QRed has no CMVP certificate.
The browser, Cloudflare Worker and registry administrator have no demonstrated
end-to-end approved configuration. A passing engineering check does not authorize
deployment or change the behavior of qred.org or cached copies.

The proposed deployment uses an existing validated software module. The
[OpenSSL FIPS Provider 3.5.9 certificate 5586](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5586)
lists Level 1 in approved mode, algorithm certificate A9077 and a sunset date
of 12 November 2031. Its caveats include the strength of generated and externally
loaded sensitive security parameters (SSPs). The certificate belongs to the
module. It provides no assurance of issuer identity, document accuracy or key
provenance. The [hardware custody requirement](NAPHSIS.md) is separate.

## What the offline check covers

The [local verifier](../tools/fips/verify.mjs) accepts one independently
authenticated QRed public key file and a complete set of decoded QR strings
for **one local record or one document bundle**. It makes no network requests.
Run it only on a trusted host with a protected build, configuration and module
directory. The host selects executable code. Never take the module directory
or key from the document.

| Input or operation | Evidence and limit |
| --- | --- |
| [Local records](COMPACT_SEALS_V3.md) | v3 Ed25519, v6 ML-DSA-65 and v7 ML-DSA-44 use the existing signed bytes. SHA-256 selects the eight-byte key ID and checks multipart digests. The full supplied public key verifies each signature. No retries with another algorithm. |
| [v5 bundles](DOCUMENT_BUNDLES_V5.md) | Check the outer digest, membership, page signatures and ordered Merkle root for multiple pages. One separately signed page of a longer document has `partialDocument: true`. |
| Key generation and signing | The engineering test holds one ephemeral key in a native session. A second generation fails. The helper verifies each signature before returning it. There is no private key import, export, backup or durable issuer signing service. |
| [PDF receipts](FINAL_PDF_RECEIPTS.md) and [issuer registry](TRUSTED_ISSUERS.md) | Interoperability tests use QRed's actual receipt code with a native signer and check the repository's ML-DSA-65 registry signature independently. Ordinary app hashing, parsing, policy decisions and test fixtures remain outside the native service. The command does not accept a PDF or authorize an issuer. |

A successful result applies to the supplied records and key. Visible paper,
QR recovery, OCR, certificate paths, revocation, timestamps and issuer authority
require separate checks. An error produces no positive result. Check the key,
complete set of seals and installation before retrying. Do not classify a
provider failure as evidence that a document was altered.

## Reproduce the engineering check

Use a disposable Linux x86-64 host with Git, the [pinned Node release](../.node-version),
npm, Perl, GCC, GNU make, binutils, tar, curl and coreutils. Work from the repository
root. Use fictional inputs. This build needs no root access and changes no system
OpenSSL settings.

```sh
npm ci --prefix frontend
archive=$(mktemp)
curl -fsSL --proto '=https' -o "$archive" https://github.com/openssl/openssl/releases/download/openssl-3.5.9/openssl-3.5.9.tar.gz
tools/fips/build-lab.sh "$archive"
rm "$archive"
export QRED_FIPS_DIR="$PWD/tools/fips/build"
mkdir -p test-artifacts/fips
node tools/fips/check.mjs > test-artifacts/fips/evidence.json
```

The [build script](../tools/fips/build-lab.sh) verifies the pinned release
SHA-256 before extraction, configures `enable-fips`, stages `install_fips`,
runs `fipsinstall -pedantic` and verifies the generated configuration.
Use the [vendor release](https://openssl-library.org/source/old/3.5/) and
independently verify its authenticity for a deployment. The build directory
contains a separate test executable for fault injection. Keep it out of releases.

The [checks](../tools/fips/check.mjs) return zero and emit a JSON report only on
success. Preserve the exact commit, working-tree state, runtime, hashes of the
binaries, configuration and dependency lock, and the test log. The
[workflow](../.github/workflows/fips-readiness.yml) repeats this on relevant
pull requests and manual runs. The report uses Node hashes for build inventory
only. It is unsigned. A clean source tree and a protected record of accepted
artifacts are prerequisites for release review.

After setup, check an independently sourced public key against newline-separated
`QRED…` fragments or complete seal URLs. Keep the inputs local. A seal may contain
the full text of the page. The command reads stdin, ignores URL origins, and
outputs status, algorithm, record count and scope flags only.

```sh
node tools/fips/verify.mjs /trusted/issuer-public-key.txt < /private/seals.txt
```

The command accepts up to 4 KiB of key data, 18 MiB of input, 4,096 unique
frames and one frame per line. It retains the [protocol limits](COMPACT_SEALS_V3.md)
and has a 60-second helper timeout. It rejects v4 account records, duplicate
or missing chunks, unsupported inputs and unavailable services. Supply a
fresh complete set on retry.

## Module boundary and failure behavior

The cryptographic boundary is the vendor's `fips.so` as defined by its
[security policy](https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp5586.pdf),
sections 2, 4, 9–11. The OS, entropy source, Node process, [record parser](../tools/fips/records.mjs),
[pipe adapter](../tools/fips/session.mjs), [C caller](../tools/fips/provider.c),
libcrypto core, configuration and operator are outside. The parser shares QRed
codecs. Only the native helper supplies security digests and signature decisions
for this command. The CLI accepts no private keys as a service. An unlabeled
Ed25519 seed is indistinguishable from public bytes. Select only the public export.

| State | Check and next action |
| --- | --- |
| Initialize | Load the specified module in a private library context with `provider=fips,fips=yes`. Require the expected name, version, running status, security checks, conditional errors, DRBG digest and TLS EMS settings, and signature digest checks. |
| Self-test | Observe the integrity pass and reject test failures. Run the provider's on-demand self-test before signaling readiness. Install the nonapproved-operation callback for application services after the internal test vectors finish. |
| Serve | The private pipe has a command byte and a four-byte big-endian input length. D hashes, G generates the test key, S signs, V verifies and Q closes. Check provider identity and read `fips-indicator` from the completed digest or key operation's own context. Require a returned value of 1 on every service. A signature mismatch is a negative verification result. |
| Fail or close | Inhibit affected output on errors, missing indicators or denial. Retire the process, free key and operation contexts and clear input buffers. The CLI waits for successful teardown before reporting success. Recover with a fresh process after correcting the cause. |

Negative controls include a changed year with a recomputed outer digest, a wrong
key, an inconsistent signed root, an altered PDF, a changed registry payload,
an incorrect installation MAC and disabled protections. A [test-only caller](../tools/fips/faults.c)
simulates a failed self-test return and omitted or denied service indicators.
It checks the output length at each failure. These tests do not establish
zeroization of host memory, entropy quality or independent algorithm validation.

## Deployment decision record

Use [FIPS 140-3](https://csrc.nist.gov/pubs/fips/140-3/final), the
[CMVP standards and SP 800-140 series](https://csrc.nist.gov/projects/cryptographic-module-validation-program/fips-140-3-standards),
[current implementation guidance](https://csrc.nist.gov/projects/cryptographic-module-validation-program/fips-140-3-ig-announcements)
and the [management manual](https://csrc.nist.gov/projects/cryptographic-module-validation-program/cmvp-fips-140-3-management-manual).
These are engineering review areas. Only CMVP determines validation.

| ISO/IEC 19790 area | Evidence now | Release evidence still needed |
| --- | --- | --- |
| 7.2 Specification | Module, services and exclusions above | Recheck active listing, exact vendor build, caveats and approved capabilities at release. |
| 7.3 Interfaces | Local pipe, bounded inputs, status-only CLI | Protect executable search paths, files, process access, dumps and host diagnostics. |
| 7.4 Roles, services and authentication | Operator supplies a pinned public key. Crypto Officer installs and controls the provider. | Name the authorized operators and record key approval and configuration change procedures. |
| 7.5 Software security | Module MAC and failure tests | Authenticate release sources, helper, dependencies and configuration separately. An attacker replacing the module and its configuration can also replace local checks. |
| 7.6 Operational environment | Initial Linux exercise on Debian 13, AMD EPYC 9V74, outside the configurations in policy Table 3 | Retain the target OS, CPU, accelerator settings, compiler and installation transcript. Match a listed environment or document an applicable porting determination. |
| 7.7 Physical security | Certificate lists N/A | Confirm the selected software boundary. Document host protection independently. |
| 7.8 Non-invasive security | Certificate lists N/A | Carry forward only the vendor's stated scope. |
| 7.9 SSP management | Full externally supplied public keys, disposable provider-generated test keys, teardown | Authenticate public key distribution. Before operational signing, document SP 800-90B entropy evidence, private key custody, rotation, recovery, zeroization and compromise response. |
| 7.10 Self-tests | Startup, on-demand test, callbacks and failure controls | Repeat on the installed target and retain positive and negative logs. |
| 7.11 Life-cycle assurance | Pinned build, dependency lock and evidence hashes | Review advisories, sign and retain accepted artifacts, define rollback and requalification for changes. |
| 7.12 Other attacks | No additional protection claimed | Review the vendor's stated mitigations and residual host threats. |

## Paths outside this profile

| Current path | Implementation and follow-up |
| --- | --- |
| Browser signing, verification and receipts | [Local keys](../frontend/src/signingKeys.js), [hashes](../frontend/src/byteCodec.js), [transport](../frontend/src/sealFormat.js) and [file receipts](../frontend/src/pdf/finalPdfReceipt.js) use Noble and Web Crypto. Exportable seeds and form strings remain outside managed key custody. No browser module, configuration or per-service approval evidence is bound to a result. |
| Account attestation | [Worker](../frontend/worker/accountAuth.js), [sessions](../frontend/worker/accountSession.js) and [identity providers](../frontend/worker/authProviders.js) use Ed25519, random values, HKDF, AES-GCM and JOSE including RS256. Obtain runtime, TLS, entropy and secret custody evidence independently. |
| Trust services | [Registry signing](../frontend/scripts/issuerRegistry.mjs) and [authentication](../frontend/src/registry/protocol.js) use Node, Noble and JOSE for ML-DSA-65 or ES256. Offline private key files, legacy authorities, registry update tools and online discovery require separate assessment. |
| Other credentials | [W3C](../frontend/src/vc/checkProof.js), [SMART Health Cards](../frontend/src/shc/verify.js), [mdoc](../frontend/src/mdoc/verify.js), [wallet](../frontend/src/mdoc/wallet.js) and [proximity](../frontend/src/mdoc/sessionKeys.js) depend on additional implementations for ECDSA, certificates, ECDH, HKDF, HMAC, AES-GCM and randomness. Exclude these services until each has its own evidence. |

For a managed release, retain a signed mapping of every in-scope service to
its module, version, certificate, settings and environment as described in the
[CMVP FAQ](https://csrc.nist.gov/projects/cryptographic-module-validation-program/faqs).
If a separate certificate bearing QRed's name is required, agree the submission
boundary and test plan with an accredited testing laboratory before claiming
submission readiness. No application or laboratory submission is part of this check.

# QRed architecture and authoritative references

This is a contributor-oriented map of the **current** implementation. It is not a replacement for the linked byte-level format documents.

## Core workflows

### Seal a PDF

`PdfSealForm.jsx` → `pdfClientSeal.js` → `pdf/readPdfText.js` and `pdf/sourceOcr.js` → signed page-body evidence (including OCR baseline where supported) → `qredSealer.js` / `sealFormat.js` → `pdf/renderSealedPdf.js` → the saved, sealed PDF.

The browser loads `pdf/pdfTools.js` on the first PDF operation or during explicit offline preparation. Its static imports include the PDF reader, source OCR adapter and watermark renderer. An open tab can reuse that code across a deployment. PDF.js workers, fonts and OCR model files remain separate resources. The OCR worker starts only when needed.

`SealPageEditor.jsx` edits page overrides separately from the document layout. `pdf/editorPreview.js` renders local previews and suggests empty squares. `pdf/pageLayouts.js` resolves each page's options before evidence planning and placement. The editor and `pdf/prepareEvidence.js` use the same record budget to check manual placements and estimate explicit footers before OCR. `pdf/qrLayout.js` computes QR boxes, first-page navigation, output size and content scale for the preview and the renderer. Final placement uses the actual signed code count. The planner still checks the actual evidence and the renderer tests readability. `pdf/prepareEvidence.js` can reuse compatible page evidence in memory for the same file. Each retry rebuilds the document root and signs again. `pdf/manualSeal.js` places and checks a single code at the requested position. Page-specific layout failures return to the editor before final-file signing or download.

Text and graphics are not interchangeable: source OCR can capture visible lettering in graphics that PDF text extraction alone misses. A generated seal must survive the actual rendered-pixel readability check or use a documented fallback. QRed markings intentionally inserted during sealing must not be treated as additions or allowed to hide original text.

`pdf/sourceOcr.js` owns the OCR worker and PDF raster lifecycle. `pdf/sourceReadings.js` reconciles independently recognized words with native PDF text and geometry using pure functions. The PDF reader imports that reconciliation directly; its existing export from `sourceOcr.js` remains available.

Account and private-key sealing share `runSealingAttempt` in `PdfSealForm.jsx` for progress, cancellation, layout recovery and cleanup. Only the active attempt can call `pdf/sealingCompletion.js` for the final download and confirmation. The provider link and authorization steps remain specific to account signing.

`pdf/sealingAttempt.js` owns the active attempt's request and phase (`idle`, `authenticating`, `sealing`, or `cancelling`). `PdfSealForm.jsx` reads the same snapshot for its controls that asynchronous callbacks use to check the current phase. Provider clicks reserve the request immediately and defer the visible phase change until native link navigation can run. Cancellation retains ownership and the busy state until the operation settles.

`pdf/usePreparedAccountSeal.js` owns background PDF preparation and provider sessions, including progress, errors, expiry refresh, retry and cleanup. Refresh prepares the current layout before creating new sessions. Cleanup releases unused sessions while the active attestation workflow retains its selected session. Preparation pauses during layout editing and after an attempt settles until the user restarts it or changes the document, layout or sealing method. Native provider-link activation and active sealing remain in the form.

`useSigningKeys.js` owns the form's in-memory key values, derivation, generation, import/export, replacement confirmation and status. `signingKeys.js` provides the underlying cryptographic and file-format operations. Equivalent key encodings keep the same optional public key identifier. After evidence preparation, `withLocalSigner` derives the public key and checks any supplied public key once per local PDF attempt. Each page and the final receipt use that signer and undergo separate verification. The signer clears its working seed and expanded secret buffers when the attempt settles, including cancellation and failure. The editable key remains in the form.

`signatureProfile.js` maps record versions to algorithms and signature sizes. [Local key files](COMPACT_SEALS_V3.md#local-key-files) select Ed25519 (v3), ML-DSA-65 (v6) or ML-DSA-44 (v7) for the page records and the final PDF receipt. Both verifiers require a matching key. Account attestations retain their separate Ed25519 trust path (v4).

### Optional public key discovery

Both verifier routes check local v3/v6/v7 records. The main app also
checks supported W3C barcodes. Both formats produce a
[shared key reference](EXTERNAL_KEYS.md#shared-key-reference) for address
planning and key selection. After consent the browser retrieves one
DID document or, for local v3 only, a GitHub or GitLab signing key list.
The resolver binds a single matching key to the approved source. Each
format verifies its own signature locally. The public key file, signed issuer
list, account pins and mdoc certificate store retain their own trust rules.
An external lookup neither writes to them nor authorizes an issuer.
Both verifier routes can use [remembered public keys](EXTERNAL_KEYS.md#remembered-public-keys)
after separate opt-in. The full verified key travels with its page in memory
under a symbol so JSON exports omit it. The personal list is independent of
published authority pins and the temporary online result.

### Verify a saved PDF or photographed paper

`QrScanner.jsx` and `verifier/scanPdf.js` → `qr/photoScanClient.js` / `qr/decodePhoto.js` / `qr/pageAlignedScan.js` → `sealCollection.js` / `qredVerifier.js` → authenticated reference → `verifier/photoOcr.js` / `verifier/photoReading.js` / `verifier/reviewFindings.js` → human review only when needed.

During a production build, `vite.config.js` lists each verifier's scripts and styles in its HTML. `verifier/prepareOfflineChecking.js` checks the cache after service worker activation, including resources loaded before the worker controlled the tab. It saves the public HTML for that path only when it matches the running asset list. The live document and review state stay in memory. Directory imports remain independent of scans.

A matching exact saved PDF may use the authenticated receipt path described in [FINAL_PDF_RECEIPTS.md](FINAL_PDF_RECEIPTS.md) without OCR review. An altered copy cannot inherit that fast-path result. Physical prints are compared to fresh original-pixel OCR; a valid signature only authenticates the reference, not the photographed ink.

`qr/cameraCaptureCoordinator.js` owns each mounted scanner's live worker, still-photo attempts, pending captures, retained pixels and shutdown. `qr/cameraSession.js` controls camera hardware; `QrScanner.jsx` handles rendering, focus and the page guide. Scan budgets and decoding algorithms remain in the existing worker and decoder modules.

`verifier/useSelectedPhotoScan.js` owns selected-photo decoding and scanning, progress, cancellation and temporary canvas cleanup. Attempts are invalidated when the document session or PDF source changes; switching views retains pending work. `SealVerification.jsx` handles file inputs, routing, disclosures and focus. `verifier/useSealVerification.js` coordinates the current document, credential readers, captured pages and trust settings. Both verifier routes use `verifier/verificationSession.js` for the selected key, its source, collected seals and verified PDF results. Selecting the same key from the same source preserves review decisions. `verifier/pdfFileCheck.js` distinguishes a new upload from a key change. A new key revokes prior proof and rechecks completed scans without replacing the selected paper. Failed reads release partial captures.

`verifier/photoCaptionRecovery.js` performs the caption-recovery stage: original-pixel crops, recognition, coordinate mapping and confirmed word replacements. `verifier/photoTextRecovery.js` coordinates bounded text retries, including crop recognition, coordinate mapping and replacement evidence. Its deadline and consumed pixel count carry forward to optional ink inspection. The existing retry modules supply planning and reconciliation rules. `verifier/photoOcr.js` retains worker ownership, guarded recognition, cancellation, the retained source image and the order of processing stages.

Shared page helpers sit below QR recovery: `qr/watermarkLayout.js` defines watermark margins and page regions, and `qr/paperGeometry.js` detects paper edges and maps page coordinates into image coordinates. PDF placement, OCR layout and camera preparation import these helpers directly. `qr/pageAlignedScan.js` owns QR sampling and recovery and retains its existing helper exports for callers using that entry point.

### W3C PDF417 barcodes

The main camera, selected-photo and single-page PDF paths recognize PDF417 on-device. The optical reader uses ZXing on a bounded luminance copy in both orientations. A PDF417 containing the existing birth certificate’s exact `VC1-R` text uses the same proof and OCR review as QR. This is a carrier extension of the birth profile.

The separate [W3C AAMVA license profile](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/#aamva-driver-license-and-identification-documents) supports an ASCII AAMVA DL/ID payload with the example's ZZ/ZZA field, CBOR-LD 1.0 registry 100, Credentials v2 and VC Barcodes v1, optionally the Utopia v2 context. The context mappings and compression table are local. The reader accepts one P-256 `ecdsa-xi-2023` assertion with an issuer-controlled `did:key`, a listed `did:web` method or an eligible [external assertion key](EXTERNAL_KEYS.md#key-and-proof-checks). It hashes the selected fields in AAMVA element-ID order with their exact values and line feeds. Only a verified proof releases fields. Unsigned fields have a separate disclosure and never enter signed-field OCR or its totals. A reviewer can add the card front. An ordinary license without a supported embedded credential yields no authenticated values. Registries authorize the specific subject type; individual status remains unavailable. The published example has a four-character short final ZZ directory length; the reader also accepts that bounded registry-100 framing. [Fixtures and scope](../tests/fixtures/w3c-pdf417/README.md).

### Birth certificate QR

The main app recognizes the [30 November 2026 W3C barcode draft, Example 1](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/#birth-certificate-0).
This is a read-only implementation of a narrow profile. The standalone
`verifier.html` continues to check QRed seals. The main camera and selected
photo paths pass intact QR text to `SealVerification.jsx`. The PDF path
can hand off one distinct credential from a single-page file without a QRed
receipt, recovered QRed seals or failed pages. Frame one code at a time.
A scan cannot guarantee discovery of every adjacent symbol.

- `vc/credentialBarcode.js` decodes up to 4,296 characters of `VC1-R` Base45
  with spaces preserved. It accepts CBOR-LD 1.0 registry 1, requires one
  bounded numeric-key map with the two exact contexts, and requires byte-for-byte
  re-encoding. Unsupported or ambiguous encodings fail closed.
- The loader serves only [Credentials v2](https://www.w3.org/ns/credentials/v2)
  from the pinned credentials-context package and [vital-records v1rc1](https://w3id.org/vital-records/v1rc1)
  from the local mapping in `vc/vitalRecords.js`. The latter implements the
  [NAPHSIS vocabulary](https://naphsis.github.io/verifiable-credentials/contexts/v1rc1.jsonld)
  using namespace and datatype groups. The upstream JSON had SHA-256
  `498f387024170f208719ff600cef6594535c8aac115a4831fad8c69abce811c6`.
  The tests pin both parsed mappings. The loader never fetches remote contexts.
- `vc/birthProfile.js` accepts the short-form BirthCertificateCredential
  with an HTTPS, constrained web DID or supported cheqd mainnet DID issuer, UTC timestamps, one newborn, optional postal address
  and up to two parents. Unknown fields, status extensions and additional
  proofs are unsupported. `vc/verify.js` verifies one `ecdsa-rdfc-2019`
  assertion using a P-256 key (embedded `did:key`, listed `did:web` or eligible
  [external assertion key](EXTERNAL_KEYS.md#key-and-proof-checks)), Digital Bazaar's
  RDF canonicalization and proof implementation, and Web Crypto. The signature
  covers the credential including undisplayed values such as birth time.
- The main app starts [signed issuer list](TRUSTED_ISSUERS.md)
  synchronization independently of scans. `registry/protocol.js` checks
  the ML-DSA-65 signature (or ES256 for legacy configurations) against an operator's independently installed pins and
  validates the schema. `registry/sync.js` reauthenticates the cached list
  and enforces monotonic updates. New schema 3 snapshots are signed
  on changes. The browser checks the exact published digest and server time
  through an HTTPS nonce exchange with the Worker at sync time. It keeps
  this bounded confirmation only in memory. The release pins QRed's registry
  authority separately from its account attestation key.
  `vc/authorization.js` evaluates exact issuer, key, type, state and dates.
  `vc/IssuerStatus.jsx` updates the review when time or the list changes.
  Individual certificate revocation checking remains unavailable.
- After proof verification, `vc/birthPageOcr.js` reads the retained camera
  frame, photo or rendered PDF page locally with bounded resources. OCR
  receives pixels independently of the signed fields and PDF text layer.
  `verifier/credentialLabels.js` and `verifier/credentialFieldMatch.js` share
  printed labels, row geometry and ambiguity checks across credential types.
  `vc/birthPageMatch.js` compares recognized words and their positions
  with the displayed fields, including the date portion of the UTC birth
  timestamp. The QR supplies no page coordinates. Locations are estimates.
- `verifier/CredentialPageReview.jsx` uses the same close-ups, zoom and decision
  controls as QRed text comparisons. `verifier/usePageReviews.js` manages
  decisions and automatic advancement for both. A nonempty set of entirely matched
  fields opens the summary directly, with no manual decisions recorded.
  Issuer authorization and status remain separate. The queue contains differences,
  uncertain readings and unlocated values. A flagged birth date comes
  first. Reviewers can include OCR matches or compare fields by eye if
  only the QR is available.
  `vc/BirthDateCheck.jsx` remains an optional second check of a selected
  date at two scales. It retains disagreements. A separate photo supplied
  there has no verified connection to the original scan.
- Decisions stay in memory for the current check. A matching value can occur
  elsewhere on a page. This workflow cannot authenticate layout or unrelated
  text and produces no QRed seal, signed page reference, account identity or
  exact-file result.

The [fixture notes](../tests/fixtures/w3c-birth-certificate/README.md) distinguish the
standalone QR from the low-resolution illustration. The browser tests in
`tests/test_vc_birth_credential.py` pair the real QR with synthetic print.
Physical printing and device capture require separate validation.

### SMART Health Cards

The main verifier routes `shc:/` codes through the camera, image and PDF
scanners. The [card reader](../frontend/src/shc/verify.js) accepts numeric
encoding of one compact JWS (up to 1,195 characters), or 2–16 numbered
parts up to 1,191 characters each. Identical repeats contribute once.
Conflicting parts fail. The file path accepts a single JWS in a
`.smart-health-card` JSON envelope up to 128 KiB. Partial scans stay
in memory. The standalone seal verifier directs readers to the main app.

The reader checks canonical Base64url, a bounded raw DEFLATE payload
(up to 256 KiB inflated), unique JSON members and a protected ES256 header.
It uses the exact issuer URL and key identifier to select one eligible P-256
public key from the [VCI snapshot](TRUSTED_ISSUERS.md#smart-health-card-directory).
It recomputes the public key thumbprint and verifies the original signed
bytes, then checks the device time against `nbf` and any `exp`. The verifier
applies cached revocations for the matching key and `vc.rid`, including
issue-time cutoffs. These local checks cannot confirm current status.

Only a missing key under a unique issuer with keys retrieved in that snapshot
can offer an [issuer website lookup](EXTERNAL_KEYS.md#smart-health-card-issuer-keys).
A one-use approval fetches the public key set and runs the same local
signature and claim checks. The result distinguishes the online key source
from the offline issuer name. Clearing or replacing the card aborts the
request and discards late responses.

The [display profile](../frontend/src/shc/fields.js) accepts a FHIR 4.0.1
collection of 1–64 entries with at most one patient. When a patient is
present, supported Immunization and Observation references must point to
that patient. The reviewed values come from the signed credential. This
path performs no medical interpretation, paper OCR comparison, holder
authentication or sign-in. Only an explicit request reveals signed fields.
Unknown issuers, failed signatures, unsupported data and revoked cards
release no patient fields or raw codes. Finishing clears the check and
invalidates outstanding reads.

### ISO mdoc

The main app reads binary [ISO/IEC 18013-5:2021](https://www.iso.org/standard/69084.html)
`IssuerSigned` structures and
successful single-document `DeviceResponse` files. The [mdoc verifier](../frontend/src/mdoc/verify.js)
verifies the ES256 COSE_Sign1 signature over the original encoded Mobile
Security Object (MSO), checks its dates and compares the digest of each
disclosed `IssuerSignedItemBytes` with the MSO entry for its namespace and
digest ID. A response must agree with the signed document type. If any of
these checks fails, the reader withholds all fields. An issuer may disclose a subset of the signed elements.

A deployment can independently install Issuing Authority Certificate Authority
(IACA) certificates through the [mdoc trust configuration](../frontend/src/mdoc/trustAnchors.json).
The local configuration starts empty. The verifier also bundles a reviewed
[Universal Verify snapshot](../frontend/src/registry/universal-verify/release.json).
Its [selection rules](../frontend/src/mdoc/universalVerify.js) and
[direct state records](../frontend/src/mdoc/stateMdl.js) only admit eligible
US mobile license authorities. Identical direct and listed roots count once. Static audit downloads never supply runtime trust.
An issuer signature can pass with an unrecognized signer. Trust requires a certificate path to a configured
authority scoped to the document type and all disclosed namespaces. See
[operator configuration](TRUSTED_ISSUERS.md#mdoc-authority-certificates).
The file parser accepts definite-length CBOR up to 1 MiB, up to 32 namespaces
and 256 disclosed elements. The issuer profile uses an untagged ES256 Sign1,
a P-256 document signer key and SHA-256, SHA-384 or SHA-512 element digests.
Binary fields display their size. Compound values display their item count.

On supported browsers, a separate [wallet request](../frontend/src/mdoc/wallet.js)
uses the Digital Credentials API with the `openid4vp-v1-unsigned` protocol.
It requests one Boolean, `org.iso.18013.5.1/age_over_18`, from an
`org.iso.18013.5.1.mDL`. The request sets `intent_to_retain` to false and
generates a fresh nonce and P-256 response-encryption key. The reader decrypts
the ECDH-ES/A128GCM response locally and verifies the ES256 device signature
using the MSO device key. The session transcript binds the presentation to
the requesting origin, nonce and response key. See [OpenID4VP 1.0, Appendix
B.2.6.2](https://openid.net/specs/openid-4-verifiable-presentations-1_0.html#section-B.2.6.2).

Issuer authentication, trust and device possession are separate outcomes.
File imports supply no live challenge. The [offline signer revocation check](TRUSTED_ISSUERS.md#mobile-license-signer-revocations)
only applies to a matching authority and document signer certificate.
Individual credential revocation is unchecked. A verifier can
pair an mdoc with a separately supplied photo, camera capture or PDF page.
The original-page camera is shared with detached QRed seal checks. The
credential field-review screen is shared with the W3C reader. It runs OCR
on page pixels without supplying signed text to the recognition engine.
The mdoc and W3C license readers compare their own eligible fields using
the same labelled-value matcher. For an mdoc paired with a multipage PDF,
the review keeps decisions and position in memory per page. On return it
renders and reads that page again. Reuse requires the same signed fields,
orientation and fingerprint of the recognized words and geometry. The
review history stores no page images. Replacing the paper resets it.
Unlabelled occurrences and ambiguous readings need human review. Compound
and binary elements are excluded. A field match does not establish that
the paper is genuine or that it and the credential describe the same record. A camera scan of an `mdoc:` engagement QR can direct
the user to a compatible proximity reader. QRed does not implement the
NFC or Bluetooth transport.

### Optional account attestation

`frontend/worker/` implements Google/Microsoft/Amazon account attestations. The browser handles the PDF and page evidence; the Worker receives constrained commitments, not full pages, document text, or photos. Private-key signing works without the Worker.

After verifying a v4 signature, `qredVerifier.js` matches the key to the
[bundled account issuer list](TRUSTED_ISSUERS.md#bundled-account-issuers).
QRed is listed for account attestations. The match supplies attribution for
both verifier routes without granting any additional signing privileges.

`byteCodec.js` provides shared byte/text encodings and hashing; `identityCodec.js` builds account identity encoding on those primitives. `sealFormat.js` uses both, while `attestation.js` adds commitments and attestation messages on top of the format. Existing codec exports remain available from `sealFormat.js` and `attestation.js`.

## Current protocol contracts

| Area | Authoritative document |
| --- | --- |
| Signed records, compression, chunk bounds, signatures | [COMPACT_SEALS_V3.md](COMPACT_SEALS_V3.md) |
| Signed page evidence, text/visual references, membership | [PAGE_REFERENCES.md](PAGE_REFERENCES.md) |
| Separate appended page bundles | [DOCUMENT_BUNDLES_V5.md](DOCUMENT_BUNDLES_V5.md) |
| Exact-file receipt checks | [FINAL_PDF_RECEIPTS.md](FINAL_PDF_RECEIPTS.md) |
| Optical recovery and print acceptance | [WATERMARK_DECODING.md](WATERMARK_DECODING.md), [WATERMARK_READABILITY_REQUIREMENTS.md](WATERMARK_READABILITY_REQUIREMENTS.md) |
| Independent sealing-time/verification OCR | [SEALING_OCR_ACCEPTANCE.md](SEALING_OCR_ACCEPTANCE.md) |
| Optional external key lookup and provider integration | [EXTERNAL_KEYS.md](EXTERNAL_KEYS.md) |
| Public issuer list and independent authority | [TRUSTED_ISSUERS.md](TRUSTED_ISSUERS.md), [REGISTRY_ADMIN.md](REGISTRY_ADMIN.md) |
| Cryptographic/account trust and privacy | [ACCOUNT_ATTESTATION.md](ACCOUNT_ATTESTATION.md), [LICENSING_AND_COMPATIBILITY.md](LICENSING_AND_COMPATIBILITY.md) |

**Important retired design:** ordinary QRed payloads now use QR binary byte segments. A separate navigation QR opens qred.org; readable fallback instructions are permitted. Hidden data after a QR terminator or URL-in-padding is *not* part of the current carrier. Rectangular pale watermark geometry remains experimental independently of binary QR message formatting.

## Testing boundaries

| Change | Minimum proof |
| --- | --- |
| Signed binary record, compression or bundle | encoder/decoder tests + wrong-key or corrupt-chunk rejection |
| OCR extraction, baseline, alignment or review | real independent source-pixel recognition, unchanged acceptance, edited-digit/banner/missing-text cases |
| Camera or QR decoding | original photo/pixel tests, worker handoff, correct session lifetime, wrong-key/incomplete-chunk negative control |
| PDF rendering or watermark placement | final raster recovery, fallback test, printable artifact where practical |
| UI/offline workflow | both verifier routes, browser interaction and offline network guard |

A recovered QR is not a passing verification result. A synthetic render is not physical print/camera proof. See [SCANNER_INTEGRATION_COVERAGE.md](SCANNER_INTEGRATION_COVERAGE.md), [SEALING_OCR_ACCEPTANCE.md](SEALING_OCR_ACCEPTANCE.md), and [fixtures README](../tests/fixtures/README.md).

## Documentation policy

`SPECIFICATION.md` and `TECHNICAL_SPECIFICATION.md` are stable entry-point indexes. `REQUIREMENTS.md` points to the authoritative [business requirements](../BUSINESS_REQUIREMENTS.md); [requirements traceability](requirements-traceability.json) connects those expectations to representative tests. `KANBAN.md` is historical. When code or tests conflict with this map, investigate and repair the map and/or code; do not silently rewrite format behavior.

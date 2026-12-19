# QRed architecture and authoritative references

Start with the workflow you are changing. Module paths are relative to
[frontend/src](../frontend/src/) unless noted. See the [protocol contracts](#current-protocol-contracts)
for byte formats and the [trust sources table](USER_GUIDE.md#trust-sources)
for what each result means.

## Core workflows

### Seal a PDF

[`pdfClientSeal.js`](../frontend/src/pdfClientSeal.js) coordinates the signing methods.
[`localCrypto.js`](../frontend/src/localCrypto.js) supplies Ed25519 and SHA-256.
The [isolated browser tests](BROWSER_CRYPTO.md) replace the provider only in their separate builds.

| Stage | Responsibility |
| --- | --- |
| Plan | `SealPageEditor.jsx` keeps page overrides separate from the document layout. `pdf/editorPreview.js` suggests empty squares. `pdf/pageLayouts.js` resolves overrides. The editor and `pdf/prepareEvidence.js` use the same record budget to check manual placements and estimate footers before OCR. |
| Read | `pdf/readPdfText.js` extracts native text. `pdf/sourceOcr.js` manages page rasters and the OCR worker for lettering that extraction can miss. `pdf/sourceReadings.js` reconciles independent readings with PDF text and geometry. The reader imports these functions directly. `pdf/sourceOcr.js` re-exports them. |
| Sign | `pdf/prepareEvidence.js` may reuse compatible evidence in memory for the same file. Each retry rebuilds the document root. `qredSealer.js` and `sealFormat.js` produce fresh [page records](PAGE_REFERENCES.md) with OCR baselines where supported. |
| Render | `pdf/qrLayout.js` computes QR boxes, first-page navigation, output size and scale for preview and rendering. `pdf/renderSealedPdf.js` uses actual signed code counts. `pdf/manualSeal.js` places and checks one code at the chosen position. |
| Finish | Rendered pixels must pass [readability checks](WATERMARK_READABILITY_REQUIREMENTS.md) or use a documented fallback. Placement failures return to the editor before `pdf/finalPdfReceipt.js` signs the file. Only the active attempt can download and confirm via `pdf/sealingCompletion.js`. |

QRed markings must neither hide original text nor count as additions during review.

#### Attempts and keys

`PdfSealForm.jsx` shares progress, cancellation, layout recovery and cleanup
through `runSealingAttempt`. Controls and callbacks read one request and phase
from `pdf/sealingAttempt.js` (`idle`, `authenticating`, `sealing` or `cancelling`).
Provider clicks reserve the request immediately but defer the phase change for
native link navigation. Cancellation keeps the request busy until it settles.

- **Account.** `pdf/usePreparedAccountSeal.js` prepares links in the background
  and handles progress, errors, retry and cleanup. Refresh uses the current
  layout. Preparation pauses during editing and after an attempt until a
  restart or a document, layout or method change. Cleanup releases unused
  sessions. The form opens the link and retains the active session.
  [Preparation can send page fingerprints before sign-in](#optional-account-attestation).
- **Wallet.** Selecting `WalletSigning.jsx` before the PDF disables account
  preparation. It discovers injected providers through EIP-6963 or
  `window.ethereum`. `ethereumWallet.js` requests account access only on
  connection and guards the attempt against account and chain changes.
  `documentRoot.js` computes the existing tree and sibling paths over
  position-bound leaves. `walletSignature.js` checks both EIP-712 responses
  against the selected address. Both verifiers check [vB pages](COMPACT_SEALS_V3.md#ethereum-wallet-seals)
  and [receipts](FINAL_PDF_RECEIPTS.md) offline, with no wallet or key
  lookup. A recovered address alone never establishes issuer recognition.
- **Local.** `useSigningKeys.js` manages in-memory keys, status and replacement
  confirmation. `signingKeys.js` generates, derives, imports and exports
  [local keys](COMPACT_SEALS_V3.md#local-key-files). `keyRandomness.js` checks
  browser random buffers and mixes optional movement input. `GenerateKey.jsx`
  handles [optional pad input](COMPACT_SEALS_V3.md#randomness-and-failures)
  in memory. Equivalent encodings
  preserve the optional public key identifier. After preparation,
  `withLocalSigner` derives and checks the public key against any supplied
  key once per attempt. QRed signs each page and the receipt with that signer, then
  verifies each signature. Success, cancellation and failure clear working seed and secret
  buffers. The editable key stays in the form.

`signatureProfile.js` maps versions to [algorithms and signature sizes](COMPACT_SEALS_V3.md).
Account records (v4) use a separate Ed25519 trust path.

### Optional public key discovery

Both verifiers check local records (v3, v6, v7, v8, v9 and vA).
For v8 and v9, `falconMrm.js` recovers the authenticated prefix with the matching
local key before decompression. These formats and vA skip online discovery.
For vA, `p256Signing.js` imports P-256 PEM keys and uses Web Crypto to sign
and verify. The single ASCII version `A` corresponds to PDF receipt mode 10. The main app also checks
W3C barcodes. Their [shared key reference](EXTERNAL_KEYS.md#shared-key-reference)
selects a destination. With approval the browser fetches one DID document
or, for v3 only, a GitHub or GitLab key list. Each format verifies its own
signature locally against one matching key. A lookup cannot authorize an
issuer or change trusted files, lists or pins.

[Remembering a verified local key](EXTERNAL_KEYS.md#remembered-public-keys)
requires separate consent. Both verifiers carry the full key in memory on
the page record under a symbol, which keeps it out of JSON exports.

### Verify a saved PDF or photographed paper

1. **Recover the seals.** `QrScanner.jsx` or `verifier/scanPdf.js` starts
   decoding. `qr/photoScanClient.js`, `qr/decodePhoto.js` and
   `qr/pageAlignedScan.js` handle worker requests, decoding and QR sampling.
2. **Authenticate the evidence.** `sealCollection.js` and `qredVerifier.js`
   verify the collected records. `verifier/pdfFileCheck.js` checks the
   [final PDF receipt](FINAL_PDF_RECEIPTS.md) against that upload and its
   records. A receipt match skips page OCR. An altered copy cannot inherit
   the result.
3. **Compare the page.** For paper, `verifier/photoOcr.js` reads the original
   pixels independently. `verifier/photoReading.js` and `verifier/reviewFindings.js`
   compare the observations to authenticated evidence and flag items for review.
   A signature cannot authenticate photographed ink.

#### State and resource ownership

| Area | Owner and lifetime |
| --- | --- |
| Camera | `QrScanner.jsx` controls the view, focus and page guide. `qr/cameraSession.js` controls hardware. `qr/cameraCaptureCoordinator.js` manages each scanner’s worker, pending and still captures, retained pixels and shutdown. Workers and decoders enforce scan budgets. |
| Selected photo | `verifier/useSelectedPhotoScan.js` manages decoding, progress, cancellation and canvas cleanup. Changing sessions or PDF sources invalidates pending scans. Switching views preserves them. |
| Document | `SealVerification.jsx` handles files, routing, disclosures and focus. `verifier/useSealVerification.js` coordinates readers, captures and trust. Both verifiers use `verifier/verificationSession.js` for key, source, seals and PDF results. |
| Recheck | Selecting the same key from the same source preserves decisions. A new key clears file proof and rechecks completed scans while retaining the paper. Failed reads release partial captures. See [lifecycle and fallback](FINAL_PDF_RECEIPTS.md#lifecycle-and-fallback). |
| OCR | `verifier/photoOcr.js` controls the worker, source image, guarded recognition, cancellation and stage order. `verifier/photoCaptionRecovery.js` recognizes original crops, maps coordinates and confirms replacements. `verifier/photoTextRecovery.js` coordinates bounded retries. Optional ink inspection shares the time and pixel budgets. |
| Geometry | PDF placement, OCR and camera preparation share `qr/watermarkLayout.js` for margins and regions and `qr/paperGeometry.js` for edge detection and coordinate mapping. `qr/pageAlignedScan.js` re-exports helpers for existing callers. |

#### Offline resources

The first PDF operation or explicit offline preparation loads `pdf/pdfTools.js`
with its reader, OCR adapter and renderer. Open tabs can reuse that code across
deployments. Workers, fonts and models load separately. OCR starts on demand.

[`frontend/vite.config.js`](../frontend/vite.config.js) lists each verifier’s scripts and styles in its HTML.
`frontend/scripts/cacheVerifier.mjs` adds subresource integrity to entry scripts,
module preloads and style sheets before hashing launch HTML. It embeds hashes
for the launch pages, manifest, dependencies, workers, signature module, OCR and
PDF resources in `sw.js`. Updates reuse matching files, download missing or
changed dependencies and save launch pages together last.

The installed worker hashes each requested release file before returning a
cached response. It rejects a mismatch with HTTP 503 and evicts that copy.
A missing dependency uses a same-origin integrity-checked fetch. Launches are
network-first to allow upgrades. They bypass the browser HTTP cache so an
offline launch always checks the installed digest.
An online launch can repair a missing launch page only with matching bytes.
The worker never crawls the full cache on ordinary startup. The first page,
service worker and browser remain trust assumptions. For a separate check
see [offline release verification](DEPLOYMENT.md#verify-an-offline-release).
The optional `verifier/prepareOfflineChecking.js` check can confirm or repair
the cache. Documents and review state stay in memory.

### W3C issuer authorization

Supported W3C barcode profiles share these checks. After the document proof
passes, `vc/statusEntries.js` checks each signed reference against
[authenticated status lists](TRUSTED_ISSUERS.md#w3c-credential-status).
`vc/CredentialStatus.jsx` updates the review when saved lists change or expire.
These results are independent of issuer authorization and paper comparison.

The public build sets `registryConfig` to `null`. No QRed list is distributed
or restored. [cheqd accreditations](EXTERNAL_KEYS.md#cheqd-accreditations)
use separate public records. `external/accreditation.js` verifies the signed
grant. `external/savedAccreditations.js` restores the reviewer’s local choices.
Both online and saved keys go through the same key selection and signature
checks. Only a verified result can display the associated issuer claims.

For an operator-configured list the following rules apply.

- `registry/sync.js` [updates the signed list](TRUSTED_ISSUERS.md#synchronization-and-decisions)
  independently of scans, rechecks cached lists and prevents rollback.
  `registry/protocol.js` checks the schema and [signature](TRUSTED_ISSUERS.md#distribution-and-signature)
  against registry pins separate from account keys.
- `registry/clock.js` keeps [publication confirmation](TRUSTED_ISSUERS.md#publication-freshness-for-schemas-2-and-3)
  in memory for the current tab.
- `vc/authorization.js` checks issuer, key, document type, state and dates.
  `vc/IssuerStatus.jsx` updates the result when the list or time changes.

### PDF text checks and review reports

`pdf/hiddenText.js` inspects PDF drawing commands for unpainted glyphs
and zero opacity. This warning is independent of exact-file verification.
Where OCR runs, `verifier/pdfLayer.js` compares each embedded text run
against overlapping words on the rendered page after orientation. It sends
no text to the recognizer. Covered text, a search layer and OCR errors
can produce similar findings. These checks cannot detect every overlay.
Processing stops at 4,096 runs, 128,000 characters, two million run and
word comparisons or 48 findings. A finding displays up to 240 characters per reading. Truncated checks require review.

`verifier/testSigners.js` matches known QRed and W3C example keys and
SHA-256 digests of ISO Annex D and AAMVA fixture certificates. Only verified
signatures get this warning. It confers no authority or status.
`verifier/ReviewReport.jsx` builds an unsigned local JSON snapshot from
selected result metadata and numbered decisions when the reviewer asks.
It excludes page contents, credentials, identities, key material and file
names. Status at verification can differ from a later registry check.
The report is neither a signed receipt nor bound to a particular file.

### W3C PDF417 barcodes

The main app runs ZXing locally on a bounded luminance copy in both
orientations for camera, photo and PDF inputs. If local thresholding
finds no credential in an orientation, the reader retries that view with a
single threshold from the image histogram, within the same deadline. After
ordinary QR and footer checks, a single license can finish before deep page
recovery when inspection finds no strong watermark pattern, compact region,
rectified grid or competing seal. Exact `VC1-R`
credential text follows the [QR workflow](#birth-certificate-qr).

The [W3C AAMVA license profile](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/#aamva-driver-license-and-identification-documents)
uses [`vc/verifyLicense.js`](../frontend/src/vc/verifyLicense.js).

- **Encoding.** ASCII AAMVA DL/ID with the example’s ZZ/ZZA field, CBOR-LD
  1.0 registry 100, Credentials v2, VC Barcodes v1 and optional Utopia v2.
  Context mappings and compression tables are local. The parser also accepts
  the example’s bounded registry-100 framing, whose final ZZ directory
  length is four characters short.
- **Proof.** One P-256 `ecdsa-xi-2023` assertion uses an issuer-controlled
  `did:key`, listed `did:web` method or eligible
  [external assertion key](EXTERNAL_KEYS.md#key-and-proof-checks).
  The hash covers selected fields in AAMVA element-ID order with exact
  values and line feeds.
- **Coverage.** For a credential in ZZ/ZZA, only a verified proof releases
  fields. The review compares only signed values. Other fields appear
  separately. Missing keys, invalid proofs and malformed ZZ data stop here.

[California DMV](https://www.dmv.ca.gov/portal/driver-licenses-identification-cards/digital-signature/)
uses ZC/ZCE and CBOR-LD registry 31000000. Require issuer number 636014,
DAJ CA, an issue date and the production DMV issuer and assertion method
[listed here](../frontend/src/vc/california.js). Require a signature from
September 29, 2025 onward. Reject conflicts with ZZ, staging issuers and
unrecognized list locations. Check the signed state, expiration date and
card number. Compare expiration with the Pacific calendar date. Check the
[California revocation partition](TRUSTED_ISSUERS.md#w3c-credential-status)
separately. An unsigned issue date cannot prove when a card was issued.

### Printed license signatures

[The verifier](../frontend/src/vc/printedSignature.js) checks one signature
format per card. It preserves the directory, field order, delimiters and
spacing. Duplicate elements, mixed proofs and invalid signatures stop review.

| State | Issuer number | Signature element |
| --- | --- | --- |
| New York | 636001 | ZN/ZNB |
| Virginia | 636000 | ZV/ZVA |
| North Carolina | 636004 | ZN/ZND |

Select the key by issuer number and element. DAJ describes the cardholder’s
address. All three profiles use P-256 with SHA-256. Decode
the Ascii85 value as a DER integer pair. Hash the original barcode bytes
with that value replaced by the same number of ASCII zeros. Only this
signed path accepts a two-entry directory with both offsets ten bytes
short. A two-digit Virginia court restriction code can also occupy ZVA.

For [AAMVA 2026](https://aamva.org/getmedia/feab821e-baa5-4524-b865-3eb172b51acd/2026-DLID-Card-Design-Standard.pdf)
version 12, follow B.6.2.1–2. Require the 80-character SIG in DL or ID.
Decode Ascii85 as two 32-byte unsigned integers. The longer DER example
in D.13 conflicts with the fixed-width rule and is unsupported. Replace
SIG's value with 80 ASCII zeros and encode the resulting string as UTF-8
for P-256/SHA-256 verification.

Without SCV, include every element. With SCV, require a complete,
nonoverlapping declaration for all other fields across every subfile.
Always cover SIG and SCV. Omit each excluded element and its following
delimiter from the signed input. Preserve subfile headers and directory
lengths. Show excluded values separately after verification. Only signed
front fields enter OCR review. See [barcode keys and certificates](TRUSTED_ISSUERS.md#printed-license-signatures).

### Offline printed key recovery

The standard app offers a separate [key check](../frontend/src/vc/printedKeyRecovery.js)
under About. It reuses the PDF417 photo worker, directory checks and
jurisdiction-specific signed bytes. It excludes California, ZZ credentials,
AAMVA SIG and SCV. Require one compatible signature field, the same issuer
number and field on all three samples, distinct license numbers and distinct
ECDSA r values. Address state does not select the issuer.

For each of the first two cards, recover possible P-256 points from the
SHA-256 digest and DER signature using SEC 1 §4.1.6. Check candidates with
Web Crypto. Only a unique intersection proceeds. Verify the third signature
directly with that point. A supplied SHA-256 fingerprint must match before
display. The check retains only transient comparison data between scans,
including salted license number hashes. Clearing the check, closing it or
leaving About discards the session. It has no enrollment or upload path.
See [key review](TRUSTED_ISSUERS.md#review-a-printed-license-key).

### Unsigned license comparison

For a well-formed DL or ID without a signature or a signature requirement, [the parser](../frontend/src/vc/aamva.js)
selects nonempty fields commonly printed on the front. The session holds them
as untrusted barcode values. Supplying a separate front starts the same local
OCR and review used for signed fields. OCR sees only the front pixels.
The matcher accepts common printed labels and date separators in the same
digit order. Weak, ambiguous, missing and unlabelled readings need review.
No agreement or review decision confers issuer trust. See the
[fictional examples](../tests/fixtures/w3c-pdf417/README.md).

### Birth certificate QR

The main app recognizes the [30 November 2026 W3C barcode draft, Example 1](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/#birth-certificate-0).
This is a read-only implementation of a narrow profile. The standalone
`verifier.html` continues to check QRed seals. The main camera and selected
photo paths route intact QR text through `vc/useBirthCredential.js`. For selected
photos, the worker can return independent credentials within the existing
65,536-character budget. Live camera scans keep a single target. The PDF path
groups up to 256 distinct page and payload pairs when the scan finishes
without a QRed receipt, recovered QRed seals or failed pages. Numbered
SMART Health Card chunks stay together per page. Mixed wallet engagements
require a separate scan. A scan can miss adjacent symbols.
`verifier/CredentialBatch.jsx` verifies each selected entry independently.
It renders the corresponding page on demand and retains decisions only
while the source, signed fields, orientation and reading still match.

- `vc/credentialBarcode.js` decodes up to 4,296 characters of `VC1-R` Base45
  with spaces preserved. It accepts CBOR-LD 1.0 registry 1, requires one
  bounded numeric-key map with the exact context sequence for its profile,
  and requires byte-for-byte re-encoding. Unsupported or ambiguous encodings fail closed.
- Birth credentials require [Credentials v2](https://www.w3.org/ns/credentials/v2)
  followed by exactly one of [v1rc1](https://w3id.org/vital-records/v1rc1)
  or [v1rc4](https://w3id.org/vital-records/v1rc4). Only v1rc4 can append
  the [QRed birth record context](NAPHSIS.md#birth-record-field-mapping)
  as a third entry. The release publishes the bundled JSON-LD file at
  `/contexts/birth-record-v1.jsonld`. The offline loader uses
  the same mapping for decompression, re-encoding and proof verification.
  It never fetches a remote context or substitutes a different version.
  `vc/vitalRecords.js` groups [v1rc1 terms](https://naphsis.github.io/verifiable-credentials/contexts/v1rc1.jsonld)
  by namespace and datatype. The upstream JSON had SHA-256
  `498f387024170f208719ff600cef6594535c8aac115a4831fad8c69abce811c6`.
  `vc/vitalRecordsRc4.json` preserves the [NAPHSIS v1rc4 definitions](https://naphsis.github.io/verifiable-credentials/contexts/v1rc4.jsonld),
  including type-scoped terms and the change from `xsd:dateTimeStamp` to
  `xsd:dateTime` for birth dates. Tests pin all four parsed contexts by
  SHA-256 of compact JSON with recursively sorted keys.
- `vc/birthProfile.js` accepts the short-form BirthCertificateCredential
  with an HTTPS, constrained web DID or supported cheqd mainnet DID issuer, UTC timestamps, one newborn, optional postal address
  and up to two parents. Unknown fields, unsupported status extensions and additional
  proofs are unsupported. `vc/verify.js` verifies one `ecdsa-rdfc-2019`
  assertion using a P-256 key (embedded `did:key`, listed `did:web` or eligible
  [external assertion key](EXTERNAL_KEYS.md#key-and-proof-checks)), Digital Bazaar's
  RDF canonicalization and proof implementation, and Web Crypto. The signature
  covers the credential including undisplayed values such as birth time.
  Both versions require a newborn name and UTC birth date and time.
  `vc/birthFields.js` accepts a full name or a given or family name
  for v1rc4. It preserves structured names and parent birthplaces without
  splitting text or assigning a numbered role from JSON array position.
  The v1rc4 profile also accepts an optional text `certificateNumber`,
  UTC `registrationDate` and newborn `sex`. It shows the date portions of
  registration and certification times when present. These fields,
  sex and gender require their own printed labels for automatic matching.
  The v1rc1 comparison keeps its historical sex label alias for gender.
- Only the extended profile permits CBOR booleans at the subject depth.
  The profile accepts them only for `deceased` and `amended`. Missing values
  stay unknown. Explicit positions bind the parents independently of RDF
  set order. Reordering the same parents preserves review order. Duplicate
  positions fail before review. The verifier releases fields and record
  indicators only after a successful proof. These indicators never supply
  evidence of revocation, current authority or current life status.
- After proof verification, `vc/birthPageOcr.js` reads the retained camera
  frame, photo or rendered PDF page locally with bounded resources. OCR
  receives pixels independently of the signed fields and PDF text layer.
  `verifier/credentialLabels.js` and `verifier/credentialFieldMatch.js` share
  printed labels, row geometry and ambiguity checks across credential types.
  They split camel case, underscores and hyphens in labels and recognize
  vocabulary such as family name and surname. License-specific synonyms
  stay scoped to license fields. A conflicting reading or weak label needs review.
  The local `verifier/credentialTemplates.json` maps section headings and
  printed labels to roles for each supported layout. Flat label mappings
  use the credential type and field path. Mobile licenses also require
  the matching namespace. Template entries cannot add fields to signature
  coverage. The birth template uses two or more distinct headings and
  nearby, aligned labels. It assigns names by signed parent role independently
  of array order. Unrecognized layouts keep the ordinary label comparison.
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
`tests/test_vc_birth_credential.py` pair the published v1rc1 QR with synthetic
print. A separate test signs a fictional v1rc4 credential with a disposable
key and checks unchanged and altered certificate numbers offline.
The extended record tests also swap two surnames in the printed parent
sections, flip both printed indicators and exercise manual suffix review.
Physical printing and device capture require separate validation.

### Other text credentials

The main app can compare a signed `VC1-R` credential even when it has no
paper template. It uses the same registry-1 framing, barcode size limit, exact
re-encoding, issuer checks, UTC dates and P-256 assertion proof as the
birth certificate reader. It selects the profile before checking the proof.
A failed birth or license check cannot enter this path.

- Credentials v2 must come first. The second context must be a nonempty
  flat map of simple terms. Each term must equal the last part of its absolute
  HTTPS identifier, such as `familyName` in `https://schema.org/familyName`.
  QRed checks the map before CBOR-LD expansion. It rejects directives,
  remapped reserved terms, remote contexts and nested contexts.
- The second credential type must resolve to a supported HTTPS identifier.
  QRed retains the full identifier. The optional issuer list uses short type
  tokens, so it cannot authorize these additional types.
- QRed imposes no separate count limit on text fields, vocabulary terms
  or entries in subject objects. The entire barcode must fit within 4,296
  characters. The subject supports four levels of named objects with
  nonempty text values up to 256 characters each.
- QRed displays each path and compares the final key.
  Shared labels, competing readings and values found without a label
  need review. Arrays and unsupported properties fail the entire check.
  QRed treats the barcode as data. It never downloads templates.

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
these checks fails, the reader withholds all fields. An issuer may disclose
a subset of the signed elements.

A deployment can independently install Issuing Authority Certificate Authority
(IACA) certificates through the [mdoc trust configuration](../frontend/src/mdoc/trustAnchors.json).
The local configuration starts empty. The verifier also bundles a reviewed
[Universal Verify snapshot](../frontend/src/registry/universal-verify/release.json).
Its [selection rules](../frontend/src/mdoc/universalVerify.js) and
[direct state records](../frontend/src/mdoc/stateMdl.js) only admit eligible
US mobile license authorities. Duplicate roots count once. Downloads for
audit never supply runtime trust. The [entry audit](TRUSTED_ISSUERS.md#audit-one-entry)
uses the same candidate rules at build time. A recognized chain reports its
specific root certificate digest, including when several roots share a
publisher. An unrecognized signer can still produce
a valid signature. Trust requires a certificate path to an authority
scoped to the document type and all disclosed namespaces. See
[operator configuration](TRUSTED_ISSUERS.md#mdoc-authority-certificates).

The file parser accepts definite-length CBOR up to 1 MiB, up to 32 namespaces
and 256 disclosed elements. The issuer profile uses an untagged ES256 Sign1,
a P-256 document signer key and SHA-256, SHA-384 or SHA-512 element digests.
Binary fields display their size. Compound values display their item count.

#### Wallet presentation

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
Individual credential revocation is unchecked.

#### Nearby mobile license

The main app reads a bounded `mdoc:` DeviceEngagement QR through Camera
or a document image. [QR parsing](../frontend/src/mdoc/proximity.js) accepts
ISO/IEC 18013-5:2021 cipher suite 1 with P-256 and a BLE peripheral-server
wallet. The reader ignores remote retrieval methods. Only **Connect to wallet**
opens the Web Bluetooth chooser, filtered to the advertised service UUID.

[QRed acts as the GATT client](../frontend/src/mdoc/bluetooth.js) (§8.3.3.1.1).
It subscribes to State and Server2Client, signals Start and writes at most
20 bytes per packet including the continuation flag. The browser hides the
negotiated MTU. One exchange has a two-minute deadline and a 1 MiB reply
limit. Completion signals End when possible. Clearing the check cancels
pending work, ignores late selections and disconnects an active link.

A fresh P-256 reader key and the original QR engagement bytes bind the
session transcript with a null handover. [Key derivation](../frontend/src/mdoc/sessionKeys.js)
uses ECDH and HKDF-SHA-256 (§9.1.1.5). Each AES-256-GCM direction sends
one message. The reader preselects all 28 [document fields](../frontend/src/mdoc/paperFields.js)
in `org.iso.18013.5.1`. It sends only the selected identifiers with
`intentToRetain` false. The profile excludes age assertions, biometric
templates, portrait metadata and domestic extensions.

The [nearby license check](../frontend/src/mdoc/nearbyLicense.js) requires
at least one requested issuer-signed field. It rejects extra fields, duplicate
identifiers and wrong types. Optional element errors may name only requested
fields absent from the reply. QRed derives omissions from the request and
verified fields. It verifies issuer data and an ES256 device signature or
an HMAC-SHA-256 device MAC derived with the signed device key (§9.1.3).
Failed live checks never fall back to file verification.

Only disclosed printable fields enter [paper comparison](#paper-comparison).
Driving categories, dates and codes appear for manual review. Portraits
and signature marks can preview as local JPEG images up to 4 million pixels
and 4096 pixels per side. Other formats, including JPEG 2000, have no preview.
The review summary distinguishes missing disclosures from printed differences.

This experimental profile omits reader certificates, wallets that only
act as BLE central, NFC and other document types. Browser permissions
may outlive the check. QRed stores no Bluetooth identifiers and sends
no QR, credential or paper to a server. See the [user guide](USER_GUIDE.md#check-a-nearby-mobile-license).

#### Paper comparison

`mdoc/MdocPaperComparison.jsx` pairs an mdoc with a photo, camera capture
or PDF page. It shares the original-page camera with detached QRed seal
checks and the field-review screen with the W3C reader. OCR sees only page
pixels. The mdoc and W3C license readers each pass eligible fields to the
same labelled-value matcher.

For a multipage PDF, the review keeps decisions and position in memory per page. On return it
renders and reads that page again. Reuse requires the same signed fields,
orientation and fingerprint of the recognized words and geometry. The
review history stores no page images. Replacing the paper resets it.
Unlabelled occurrences and ambiguous readings need human review. Compound
and binary elements are excluded. A field match does not establish that
the paper is genuine or that it and the credential describe the same record.

### Optional account attestation

The [account Worker](../frontend/worker/) handles Google, Microsoft and
Amazon attestations. [Sign-in preparation](ACCOUNT_ATTESTATION.md) can
send page commitments before provider selection. PDFs, photos and text
stay on the device. Local signing requires no Worker.

`byteCodec.js` provides byte and text encodings and hashing. `identityCodec.js`
uses these primitives to encode account identity. `sealFormat.js` uses both.
`attestation.js` builds commitments and messages on that format. Both
modules retain their codec exports.

After v4 verification, `qredVerifier.js` checks the
[bundled account issuer list](TRUSTED_ISSUERS.md#bundled-account-issuers)
for attribution on both routes. The QRed entry grants no other issuing authority.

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

**QR compatibility.** Payloads use binary byte segments. A separate QR
opens qred.org. Readable fallback instructions are allowed. No carrier data
or URL follows a terminator. Rectangular pale watermark geometry remains
experimental. See [compatibility limits](LICENSING_AND_COMPATIBILITY.md).

## Testing boundaries

| Change | Minimum proof |
| --- | --- |
| Signed binary record, compression or bundle | encoder/decoder tests + wrong-key or corrupt-chunk rejection |
| OCR extraction, baseline, alignment or review | real independent source-pixel recognition, unchanged acceptance, edited-digit/banner/missing-text cases |
| Camera or QR decoding | original photo/pixel tests, worker handoff, correct session lifetime, wrong-key/incomplete-chunk negative control |
| PDF rendering or watermark placement | final raster recovery, fallback test, printable artifact where practical |
| UI/offline workflow | both verifier routes, browser interaction and offline network guard |

Test optical recovery and authentication separately. Physical print and
camera claims require physical evidence. See [scanner coverage](SCANNER_INTEGRATION_COVERAGE.md),
[OCR acceptance](SEALING_OCR_ACCEPTANCE.md) and [fixtures](../tests/fixtures/README.md).

## Documentation policy

The [documentation map](README.md) distinguishes indexes, current contracts
and historical reports. The [traceability matrix](requirements-traceability.json)
links [business requirements](../BUSINESS_REQUIREMENTS.md) to representative tests.
Investigate conflicts with code or tests before changing a format.

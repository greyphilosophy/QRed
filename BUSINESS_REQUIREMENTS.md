# QRed business requirements

**Current product contract, December 2026.** Use the stable BR identifiers
to find technical contracts and [representative tests and manual checks](docs/requirements-traceability.json).
Technical contracts govern implementation. The matrix does not certify coverage or test results.

QRed helps people detect changes to printed and shared documents. Verify the
signed evidence and compare it with the document as separate tasks.

## Requirements

### BR-01 — Local processing

- Seal one PDF at a time in the browser. Keep original files, pixels, recognized text and local private keys on the device.
- Check release hashes before serving installed verifier resources. Reject altered bytes. A signed release must let recipients check the offline app and registry bundle independently of the installed app.
- Generate and sign a machine-readable software bill of materials (SBOM) with every offline release. Bind it to the source revision and the verifier archive.
- Support offline sealing with a local key and offline checking once resources and trust keys are available. Cache public verification resources automatically on service worker installation and updates. Both verifiers must reopen offline while those files remain cached. Reloading clears the review.
- Before each [external key lookup](docs/EXTERNAL_KEYS.md), show the identifier and destination, explain what the request reveals and get consent. Keep local checking available. Never send seals, signatures, key files, page images or text to a key service.
- Let users select wallet signing before opening a file to prevent account preparation. Request access only on connection. Disclose the public address, network and fingerprints shared with the wallet. Keep PDF bytes, file names and recognized text out of signing requests.
- Discard lookup responses when the check ends. Saving a verified public key requires separate approval.

[Processing rules](docs/BUSINESS_RULES.md)

### BR-02 — Discovery and recovery

Provide a separate navigation QR or readable address. Require no native app.
Offer **Camera**, **File** and **Seal PDF** on the home page. Offer the wallet
age check only in **About** on supported browsers. Put issuer key import
inside the document check only. Recover ordinary binary QR messages from PDFs,
photos and supported cameras. Display arbitrary QR contents where supported.

[QR compatibility](docs/LICENSING_AND_COMPATIBILITY.md)

### BR-03 — Signed page evidence

Sign canonical text, required OCR line readings, eligible optional observations
and visual references or explicit blank evidence. Reject unsupported or
inconsistent preparation. Never silently sign partial text. Report unavailable OCR.

[Page references](docs/PAGE_REFERENCES.md)

### BR-04 — Trusted authentication

Authenticate complete records with an independently trusted issuer key or a
bundled account authority. Never report complete authentication if evidence is
missing, conflicting, invalid or untrusted. Neither key IDs nor provider profiles
establish legal identity or organizational authority.

#### Ethereum wallet seals

In the ordinary build, support MetaMask and compatible browser wallets with
a regular Ethereum signing account. Request one typed signature on the
document root and one on the finished PDF per successful attempt. Stop on
rejection, cancellation, account or chain changes, or a mismatched signature.
Never request a transaction or a private key.

Both verifiers must independently check page membership, the signed position
and count and the full recovered address offline. Display the address and
chain ID separately from identity or issuer recognition. A valid signature
proves control of that address at signing. Require independent confirmation
of the signer. Do not infer chain state or smart contract authority.

#### Local seals and key lookup

Default to Ed25519. Offer ML-DSA-44 and ML-DSA-65. Allow one QR for a
complete ML-DSA-44 record that fits. Preserve the algorithm during layout
recovery. Sign the finished PDF with the same key and algorithm. Both
verifiers must use the [record version’s algorithm](docs/COMPACT_SEALS_V3.md)
and matching independent public key.

In the ordinary build, support dedicated local ECDSA P-256 signing keys
from unencrypted PKCS#8 PEM files and public SPKI PEM files. Verify with
SHA-256 and canonical low-S signatures. Keep these keys out of online lookup.

Offer FALCON-MRM-512 and FALCON-MRM-1024 as experimental local options in
the ordinary build. Allow dedicated binary Falcon signing and public keys.
Require a separate public key to recover the signed page. Withhold
page content until authentication succeeds. Keep experimental keys out of
online discovery, validated-provider deployments and isolated evaluations.
Use disposable keys and test documents. Neither message recovery format has NIST approval.

Prefer browser Web Crypto for supported ML-DSA operations. Keep the same
algorithm offline on older browsers. A deployment that requires a validated
ML-DSA provider must block these operations without documented coverage,
including authentication of cached issuer lists.

The ML-DSA policy leaves Ed25519 key generation, private-key import and
account sealing available. An imported key alone cannot prove its origin.

In the ordinary build, allow optional movement input for one key. Collect
only deliberate pad interactions, keep them local and give them no credit
toward required randomness. Require fresh browser randomness for every
local key and every randomized ML-DSA or FALCON-MRM signature.
Stop the operation on failure. Never cache random bytes for a later request,
retry with a different provider or switch to deterministic signing on failure.
Verification with a public key must remain independent of signing randomness.

Use the verification-only Go module automatically in Camera, File and the
standalone browser verifier for Ed25519 QRed signatures and SHA-256
document checks. Cache its public code for offline use. Check its integrity,
startup tests and service indicators. Report an unavailable check if it
fails and never retry that operation with another provider. Keep ordinary
sealing, saved keys, registry access and optional lookups available.
Keep evaluation switches out of the ordinary interface.

Offer an explicit [restricted browser session](docs/BROWSER_CRYPTO.md#restricted-session-in-the-app)
for local Ed25519 seals, offline verification of account signatures and
SHA-256. Accept account signatures only under the installed authority pins.
Keep account issuance disabled. Verify a provisioned issuer list with an
independent Ed25519 pin over the same payload as the standard release.
Keep ML-DSA optional for standard document signing. Allow an offline export
of release identifiers, service evidence and environment review status.
Exclude document data, signer identities and private keys. Identify the
session and report as an evaluation. Allow an
installation to require it. Check the module and its worker before use and
after an offline restart. Block unsupported services and stop on missing
service evidence. Never substitute a standard provider in that session.
A provider failure cannot establish document tampering or authenticity.

Offer a verification-only session and dedicated build. Apply the same checks
on every browser without a device allowlist. Limit the Go caller to Ed25519
verification and SHA-256. Exclude signing, key creation and private-key
derivation. Require the module to recheck both asset digests. Export the
observed checks without device details or a claim of deployment approval.

The [offline evaluation](docs/BROWSER_CRYPTO.md#single-file-offline-verifier)
must allow only public verification and hashing. Report partial coverage.
Bind its technical evidence to the tested build and environment.
The [managed review](docs/BROWSER_CRYPTO.md#managed-browser-review) must
verify release approval and reject incompatible or superseded releases
within the managed profile. Require the receipt and recovered page seals
for a complete PDF match. Keep installation trust and device inventory
under independent administrative control.
The [offline release workflow](docs/BROWSER_CRYPTO.md#offline-release-workflow)
must authenticate the full launcher before installation, support a separate
release authority, keep its secrets off verifiers and distinguish reported
environment evidence from authorization.

- Allow a signed public key identifier. Keep it for equivalent encodings of the same private key. Clear it on key replacement. Accept a recipient’s identifier only when the seal omits one.
- Try local keys first. For unknown keys, allow lookup by independently confirmed `did:web` or cheqd identifier. For local Ed25519 seals, support GitHub and GitLab signing keys and SSH public key export.
- For local seals and supported W3C credentials, require one matching signing key at the approved source. Verify the original signature locally. Name the source and any GitHub or GitLab account listing the key. Leave signer identity unconfirmed.
- Never use a lookup to establish account control, authorize issuance or override an exclusion or failed signature.

After a local QRed seal verifies with an imported or published key, let the
reader [save, rename or forget that key](docs/EXTERNAL_KEYS.md#remembered-public-keys).
Store only the public key, label, date and optional provider and host in this
browser. Respect explicit key selection. Recheck each signature and applicable
receipt with the full key. A saved key cannot confirm current publication or
authorize account or credential signatures.

#### Signer review

Show signer information first and again in the summary. Moving on records
no decision about trust or text. For local signatures, show the key ID and explain
its limits. Identify an account only after authenticating its attestation.
Attribute it to QRed only if the full key matches both the bundled entry and
the independent account pin.

For each authenticated account, emphasize the full email alongside the
display name and its source. Explain that names alone cannot identify people.
Ask **Do you recognize this email address?** before page review, in the
summary and on exact PDF results. Keep answers optional and editable for
this check only. **No** or **Not sure** prompts independent confirmation
through a trusted channel. Answers affect neither authentication nor page review.

Flag verified signatures made with known example keys or test certificates.
Match the signing material itself. A test match never adds trust. Absence
of a warning cannot establish production use.

#### W3C barcodes

Support [birth certificates](docs/ARCHITECTURE.md#birth-certificate-qr) and
[other supported text credentials](docs/ARCHITECTURE.md#other-text-credentials) in QR or PDF417.
Support [AAMVA licenses](docs/ARCHITECTURE.md#w3c-pdf417-barcodes) in
PDF417. Keep these checks outside QRed seal collections and exact PDF verification.

- Report signature, claimed issuer, independent authorization and status availability separately.
- For birth certificates, use the exact signed Vital Records context (`v1rc1` or `v1rc4`) offline. Reject unfamiliar versions. For `v1rc4`, distinguish sex from gender and compare the certificate number, registration date and certification date when present. Require corresponding labels for those comparisons.
- Support the [24 birth record items and two indicators](docs/NAPHSIS.md#birth-record-field-mapping) with the versioned QRed extension. Bind each parent's data to a signed position. Keep unknown indicators, signed record facts, printed agreement, issuer authorization and current revocation separate. Keep the record values out of reports and network requests.
- For a photo or PDF with independent supported credentials, keep each credential, page comparison and review separate. Keep numbered parts of one code together. Preserve QRed seal and receipt handling.
- For supported [W3C status references](docs/TRUSTED_ISSUERS.md#w3c-credential-status), authenticate both signatures and check the index locally. Report revocation and suspension as reasons to withhold acceptance. Report refresh as a newer version. Never infer clearance from missing or stale evidence. Never use a scan to request a list or publish an index.
- For California DMV cards, require a production ZCE proof for issue dates from September 29, 2025. Check signed expiration, revocation and signature separately. Keep card information local.
- For New York, Virginia and North Carolina printed cards, identify a matching independently recovered key and disclose that the issuer has not confirmed it. Keep individual license status separate.
- Keep [printed key recovery](docs/TRUSTED_ISSUERS.md#review-a-printed-license-key) separate from document verification. Require a unique candidate from two distinct cards and check it against a third. Never enroll a recovered point from the browser. Require independent evidence of issuer control before adding any new key.
- For AAMVA version 12, check full or partial barcode signatures offline. Distinguish issuer certificates approved by the deployment from a public certificate pair supplied for one check. Withhold review on ambiguous coverage, unmatched keys or known signer revocation.
- At 4:20 a.m. Pacific daily, check configured public lists against their pinned issuer, key, signature, purpose, dates and caching policy. Serve original signed bytes temporarily. The standard app automatically saves verified copies from its own origin for offline use. Keep this independent of scans and reusable across jurisdictions.
- For a signed credential, show fields only after signature verification. Mark signed license fields and compare only those fields.
- Compare all fields in a supported generic text credential that fits the barcode. Preserve distinct paths for repeated names.
- For a license without an embedded credential, offer a local front-to-barcode comparison. Show values only after the reviewer supplies the front. Report consistency separately from issuer authenticity, which remains unverified. Never offer this path for a malformed credential, a missing key or a failed proof.

#### SMART Health Cards

1. Match the signed issuer address and key in the [verified offline VCI snapshot](docs/ARCHITECTURE.md#smart-health-cards).
2. For a missing key, allow [one approved request](docs/EXTERNAL_KEYS.md#smart-health-card-issuer-keys) to the displayed issuer endpoint. Require one exact issuer, a nonempty key set retrieved in that snapshot and no cached revocation list for that key ID. Never send the card, key identifier or patient data. Credit the website for the key and the directory for the issuer.
3. Distinguish missing keys from failed signatures. Report shared keys, historical entries and offline status limits. Require a valid signature, valid dates and all applicable cached revocation checks. Never bypass a failure or unresolved required check.
4. Reveal selected patient fields locally only on request. Clear partial codes and results when the check ends.

#### ISO mdoc

- Before displaying any field, verify the issuer signature on the [Mobile Security Object](docs/ARCHITECTURE.md#iso-mdoc), its validity and every disclosed issuer-signed element’s digest.
- Require a path to an independently installed authority approved for the type and disclosed namespaces before reporting issuer trust.
- File imports provide no proof of device possession. For wallet age checks, verify the device signature against the current browser request. Accept only the requested signed Boolean age claim.
- For a [nearby wallet QR](docs/ARCHITECTURE.md#nearby-mobile-license), preselect all supported document fields. Show the scope and let the verifier narrow the request before explicit Bluetooth approval. Request no retention. Require device proof bound to this exchange and a nonempty subset of the requested issuer-signed fields. Reject unsolicited fields. Identify omissions separately from OCR findings. Clear or cancel the exchange when the check ends.

#### Issuer authority and status

The public app has no QRed-operated W3C issuer list. Do not publish, fetch
or restore the former list. Keep account attestation pins separate.

- Let reviewers choose a [cheqd accreditation](docs/EXTERNAL_KEYS.md#cheqd-accreditations). Disclose each lookup before sending identifiers. Never send a document or follow links from a record.
- Verify the accreditor’s signature and the document signature separately. Attribute only signed claims to the accreditor and identify local labels. Distinguish listed types, dates, current authority and revocation.
- Save public sources only with consent. Support offline checks, manual refresh and deletion. A lookup failure must leave saved evidence intact.

Package public sources as one offline [registry index](docs/TRUSTED_ISSUERS.md#offline-registry-index).
Keep publisher, scope and upstream evidence separate. Bind file digests, lengths,
paths and the source revision to the release. Exclude local records and scanned
identifiers. A release signature cannot authorize an issuer.

Make each bundled public record searchable and exportable offline. Identify
the public source, scope, retrieval or inclusion date, verification method and
SHA-256 input. Require an issuer publication, issuer-published fingerprint or
attributed authenticated public registry for issuer recognition. Email-only
or recovered material without independent ownership evidence grants no
issuer authority. Keep unsigned domain directories informational.

Independent deployments can configure a [signed W3C registry](docs/TRUSTED_ISSUERS.md)
for their own issuer policy, administration, review, rotation and historical
audit. For those deployments apply these rules.

- Sign each changed snapshot. New authorities use ML-DSA-65. Pin the algorithm and authority keys independently. Authenticate complete snapshots, resist rollback, preserve version history across migration and retain the last authenticated copy offline. Refresh independently of scans.
- Publish only the identifier, public material and authorization dates per new key. Equal start and end dates exclude every signing date.
- Require a current list, exact issuer and authorized key, and explicit credential-type approval. Schemas 2 and 3 require [recent live confirmation](docs/TRUSTED_ISSUERS.md#publication-freshness-for-schemas-2-and-3) of the exact signed file. Device time or cached timestamps alone cannot establish freshness.
- Distinguish saved issuer, type, key and signing-date matches from current authorization. Report suspension, revocation, retirement and stale, expired or unavailable evidence separately. A missed refresh alone cannot invalidate a signature.

For [mobile license lists](docs/TRUSTED_ISSUERS.md#mdoc-authority-certificates),
publish verification data. Show the source and inclusion check date offline,
plus version and publication date when supplied. Monitor changes independently
of scans and review before distribution. Use automatic checks where permitted.
Monitor New Mexico’s Mobile ID page and certificate archive automatically.
Require review if the download link changes, becomes ambiguous or disappears,
or if the archive changes. Review Illinois and Montana publications manually
and verify cached certificates offline.

Block disclosure for signer certificates on their authority’s authenticated
[revocation list](docs/TRUSTED_ISSUERS.md#mobile-license-signer-revocations).
Show the list’s dates and scope separately from individual license status.
Missing or overdue lists cannot establish current status.

#### Domain context

For eligible authenticated accounts or verified domain keys, QRed may show
[public directory matches](docs/TRUSTED_ISSUERS.md#public-directories-in-the-verifier-release).

| Directory | Permitted match |
| --- | --- |
| ROR | Exact, unique domain of an active organization |
| CISA | Registered `.gov` domain, including a parent registration |
| FDIC BankFind | Exact website host reported by one active institution |

A match cannot establish a key, identity, authority, bank account, affiliation
or payment.

### BR-05 — Independent comparison

Read original pixels independently. Only then may authenticated sealing-time
OCR resolve ambiguity. Preserve changed, added and missing readings for human
review. OCR and lossy images can miss alterations even when a seal verifies.

1. Across available pages, review flagged sealed wording and missing source readings first. Then check possible additions and other marks. Name the task on the review card.
2. Separate distant additions into individual close-ups and decisions when word positions are reliable. Label unconfirmed QRed markings separately. Distinguish the standard caption from signed text.
3. For text, offer **No difference**, **Difference found** and **Can't tell**. For possible additions or uncertain lettering over artwork, ask whether they look original. Offer **Looks original**, **Looks added** and **Can't tell** in the same order and colors. Decisions never change authentication.
4. Advance after each decision by default. Offer an option to stay. Support **Previous** and browser Back and Forward. Navigation alone must never record or clear decisions.

Flag explicitly invisible PDF text. On pages undergoing OCR, compare
embedded text with the independent reading at its location. Show possible
discrepancies and incomplete checks separately from signature results.
A searchable scan or reading error can also explain a discrepancy.

Offer an optional local JSON report at review completion. Keep signature
results, test warnings, comparison and reviewer decisions distinct. Identify
unfinished reviews. Exclude names, identifiers, document contents, images,
keys and raw readings. Clearing the check cannot delete downloaded files.

Compare only covered, printable fields. Match field keys, common printed
labels and labels within recognized form sections. Keep templates local and
data-driven. For unfamiliar forms, compare by key and known vocabulary.
Preserve the signed values. Send ambiguous readings to review. Agreement
cannot establish issuer authority, individual status or whole-page authenticity.

- **Birth certificate.** After signature verification, read the visible page automatically. If every displayed field matches, open the summary with issuer authorization and credential status visible. Review changed, unclear and missing values individually. Locate and highlight a changed birth year on legible pages without manual cropping. Allow manual comparison for barcode-only or unreadable pages.
- **mdoc with paper.** Compare disclosed printable fields with independent OCR. Review discrepancies and uncertainty. Retain decisions per page in memory for this check only. Reuse requires identical paper, page, signed fields, orientation, readings and word locations.

[OCR acceptance](docs/SEALING_OCR_ACCEPTANCE.md)

### BR-06 — Exact-file verification

Require a [final-file receipt](docs/FINAL_PDF_RECEIPTS.md) for every new output
or fail issuance. Exact success requires authenticated finished bytes and
complete ordered records under the same trusted key or verified wallet address
and chain ID. Keep wallet ownership unconfirmed. Show signer information
directly without OCR or review. Missing or invalid proof prevents exact success.

Revoke prior proof on replacement, cancellation or trust changes. A key change
rechecks the available PDF without replacing paper or restarting a failed read.

### BR-07 — Readable layout

Prefer recoverable pale watermarks with QR corners clear of original artwork. Require simulated
low-contrast checks for page-aligned seals. Use only verified fallbacks or
complete appended bundles allowed by the layout. Never omit required evidence.
Limit payload codes to four per original sheet and six per appended sheet.

Let issuers preview and override each page. A manual square sets placement
only. Sign the whole original page in its document. Confirm suggested empty
boxes. Disable manual placement when a signature alone needs multiple codes.
Before OCR, flag manual placements and explicit footers that cannot fit the
minimum code count. On failure, return to the affected page with the reason
and selections intact. Allow revision and retry before download.

[Watermark acceptance](docs/WATERMARK_READABILITY_REQUIREMENTS.md)

### BR-08 — Complete multipage evidence

Require deterministic multipart reconstruction, signed page membership and
bounded [document bundles](docs/DOCUMENT_BUNDLES_V5.md). Missing, corrupt or
conflicting pieces prevent complete verification.

### BR-09 — Account attestation

Allow independently configured Google, Microsoft and Amazon accounts to
authorize page commitments and the finished-file fingerprint within one
fixed five-minute [document session](docs/ACCOUNT_ATTESTATION.md). Keep files,
text and local keys on the device. Unsalted fingerprints and identity
metadata can identify a document or person.

Keep provider callbacks outside the installed app’s link scope.
After a verified sign-in, try to close the sign-in tab. If it stays open,
explain how to return to the installed app or browser tab holding the PDF.
Closing a tab alone must never authorize sealing.

### BR-10 — Bounded workflows

- Support tall and wide paper in either camera orientation. Adapt the guide to stable edges. Keep controls clear of the sheet. Orient text for reading and review. Allow manual quarter-turns and keep highlights aligned.
- Bound scanning, decompression and OCR. Support cancellation, retakes and cleanup. Dismiss failed scans in the main camera without closing it or triggering capture.
- Explain incomplete, uncertain and unauthenticated results. Never persist document evidence in browser storage or promise forensic erasure.

[Scanner acceptance](docs/SCANNER_ACCEPTANCE.md)

### BR-11 — Public format and honest claims

Document experimental byte formats, trust boundaries and limitations. Describe
the implementation as [source-available and noncommercial](docs/LICENSING_AND_COMPATIBILITY.md).
Claim no certification, formal conformance, patent clearance, confidentiality,
issuer registration or revocation service, or perfect visual comparison.

## Non-goals and compatibility

QRed cannot prevent copying or act as a records custodian or legal authority.
Compatibility may evolve until deployments require stable backward support.
Retired post-terminator QR padding remains unsupported. Digital checks cannot
establish physical reliability. Use the [print and phone benchmark](docs/PHYSICAL_PRINT_BENCHMARK.md).

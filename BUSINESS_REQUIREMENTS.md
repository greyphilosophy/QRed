# QRed business requirements

**Status: current product requirements (December 2026).** These stable IDs identify product expectations, not a claim of complete coverage. The [traceability matrix](docs/requirements-traceability.json) lists representative automated evidence and manual limits. Detailed technical contracts remain authoritative for implementation.

QRed makes printed and shared documents tamper-evident through signed evidence, prioritizing readability, local processing and an honest distinction between authentication and comparison.

## Requirements

### BR-01 — Local processing

Seal one selected PDF in the browser. Original files, pixels, recognized text and local private keys stay on-device. Local sealing and checking work offline once required resources and trust keys are available. After explicit preparation on the first visit, the selected verifier must reopen offline while its public files remain cached. Reloading clears the active review.

Before any [external key lookup](docs/EXTERNAL_KEYS.md), show the identifier and destination, explain the disclosure and obtain consent for that request. Keep a local path available and discard lookup responses when the check ends. Saving a verified public key for reuse requires a separate explicit choice. Never send the seal, signature, key files, page images or text to a key service.

Contract: [BUSINESS_RULES](docs/BUSINESS_RULES.md).

### BR-02 — Discovery and recovery

Open QRed using a separate navigation QR or readable address, without a native app. Start checking from Camera or File on the home page; issuer-key import belongs inside the document check rather than on the home page. Recover ordinary binary QR messages from PDFs, photos and supported cameras. Display arbitrary QR contents where supported.

Contract: [LICENSING_AND_COMPATIBILITY](docs/LICENSING_AND_COMPATIBILITY.md).

### BR-03 — Signed page evidence

Sign canonical text, required OCR line readings, supported optional OCR observations and visual references or explicit blank evidence. Reject unsupported or inconsistent source preparation rather than silently signing partial text. Disclose unavailable OCR.

Contract: [PAGE_REFERENCES](docs/PAGE_REFERENCES.md).

### BR-04 — Trusted authentication

Authenticate complete signed records using an independently trusted issuer public key or bundled account authority. Missing, conflicting, invalid or untrusted evidence cannot establish complete authentication. Key IDs and provider profile identities are not legal identity or organizational authority.

Support local signing with Ed25519 by default and a choice of ML-DSA-44 or ML-DSA-65 for post-quantum signatures. Allow a single QR code for a complete ML-DSA-44 record that fits. Both verifier routes must check each record with the algorithm specified by its version and a matching independent public key. Use the same algorithm and key for the finished PDF. If the chosen signature and required evidence cannot fit, offer layout recovery without changing the signing algorithm.

Allow an optional signed public key identifier in local seals. Keep the identifier when reopening an equivalent encoding of the same private key and clear it on replacement. Check available keys locally first. For an unknown key, a recipient can use an independently confirmed identifier to retrieve a candidate key from a supported did:web host or cheqd. For local Ed25519 seals, also support public signing keys listed by a GitHub or GitLab account. Let the signer export just the public key in SSH format for publication. Accept a recipient-supplied identifier only if the seal omits one.

For both local seals and supported W3C credentials, require one matching signing key at the approved source. Verify the original signature locally and name the source. For a GitHub or GitLab match, show which account lists the key and leave signer identity unconfirmed. A lookup cannot establish account control, grant authority, replace a failed signature or override an exclusion.

Show signer information as the first step before page review and repeat it in the review summary. Identify an account only when its attestation authenticates. Attribute QRed account attestations to QRed only when the verified signing key matches the full bundled entry and the independent account pin. For local signatures, show the key ID and explain that it cannot identify a person on its own. Continuing to page review records no trust decision or reading assessment.

For each authenticated account, emphasize the full email address alongside the display name and its source. Explain that the name alone cannot establish identity. Ask **Do you recognize this email address?** before page review, in the summary and directly on exact PDF results. Keep optional answers editable for this check only. **No** or **Not sure** prompts independent confirmation through a trusted channel. Answers do not affect authentication or count as page review decisions.

For a supported W3C birth certificate in QR or PDF417, or a W3C AAMVA license in PDF417, show the signature check, the claimed issuer, independent authorization and status availability separately. Display credential fields for comparison only after a successful signature check. Identify each covered license field and keep unsigned values outside the signed-field comparison. Keep these results outside QRed seal collections and exact-file verification. See the [supported profile](docs/ARCHITECTURE.md#birth-certificate-qr).

For a [SMART Health Card](docs/ARCHITECTURE.md#smart-health-cards), check the signed issuer address and signing key together using a verified offline VCI Directory snapshot first. Only for a missing key under a unique listed issuer whose keys were retrieved in that collection, allow the reader to approve one request to the displayed issuer key endpoint. Never send the card, key identifier or patient data. Attribute an online key to its website separately from the issuer listing. Never override a failed signature or unresolved required revocation check. Verify the signature, validity period and applicable cached revocations before releasing selected fields. Distinguish missing keys from a failed signature. Keep patient data local and hidden until the reader opens the fields. Clearing a check discards partial codes and results. Report shared keys, historical entries and the limits of offline status checks.

After a successful native local-key signature check with an imported or externally published key, let the reader label and save the public key on that browser. Store only the public key, label, date and optional source provider and host. Support renaming and forgetting. Independently verify each subsequent signature under the full key, including a final-file receipt where applicable. Keep remembered matches separate from current online evidence and account or credential authority. Never silently override an explicitly selected key.

For an eligible authenticated account or successfully verified domain key, the verifier may show an exact unambiguous active organization domain from ROR, a registered .gov domain from CISA and an exact website host reported by one active institution in FDIC BankFind. Identify a parent registration only for CISA. A bank website match cannot verify an account, bank affiliation or payment. This context must never grant a key, an identity or document authority.

For a supported ISO mdoc file, verify the issuer signature over the Mobile Security Object, its validity and the digest of each disclosed issuer-signed element before displaying any field. Report issuer trust only for a path to an independently installed authority approved for the document type and disclosed namespaces. For public mobile license lists, publish the verification data and identify the provider, version and publication date when supplied, and inclusion check date offline. Block disclosure for a signer certificate listed in an authenticated offline revocation list for its authority. Distinguish the signed list’s dates and scope from an individual license’s status. Absent or outdated lists cannot establish current status. Automatically check for changes independently of scans and review changes before distribution. An imported file supplies no proof that its presenter controls the holder's device. A wallet age check must verify a device signature bound to the current browser request and accept only the requested signed Boolean age claim. When a recipient supplies a paper image with an mdoc, compare printable disclosed fields against independently recognized page text and route differences and uncertainty to review. Keep individual status, paper agreement and issuer authentication distinct. See the [mdoc profile](docs/ARCHITECTURE.md#iso-mdoc).

A configured [trusted issuer registry](docs/TRUSTED_ISSUERS.md) must authenticate complete signed snapshots against independently installed authority keys, resist rollback and retain the last authenticated version offline. New registry authorities sign snapshots with ML-DSA-65. Verifiers pin the signing algorithm and preserve version history across migration. Sign new lists on changes. Refresh independently of scans. Publish only the identifier, public material and authorization dates for each new W3C registry key. Equal endpoints exclude all signing dates. For schemas 2 and 3, require a recent live confirmation of the exact signed file before claiming current authorization. A device clock or cached timestamp alone cannot establish it. Show an exact saved issuer, type, key and signing-date match separately from current authorization. A missed refresh alone must never imply a signature failure. Require a current list, explicit credential-type approval and an exact authorized issuer and signing key before reporting current authority. Distinguish suspension, revocation, retirement and stale, expired or unavailable evidence. Keep the default birth certificate trust set empty. Support independent administration, review, rotation and historical audit outside the verifier.

Contract: [COMPACT_SEALS_V3](docs/COMPACT_SEALS_V3.md).

### BR-05 — Independent comparison

Recognize original pixels independently before comparing them with authenticated evidence. Original OCR observations may resolve ambiguity only after independent recognition. Preserve changed, added and missing readings and support human review. A valid seal does not establish that paper is unchanged; OCR and lossy references can miss changes.

Across the available pages, guide the reviewer through flagged sealed wording and missing sealing-time observations first. Then switch to possible additions and other document marks. Identify the current task on the review card.

Advance automatically after a review decision by default, with an option to stay on the current reading. Support revisiting readings with Previous and browser Back/Forward while preserving recorded decisions. Navigation alone must not record or clear a decision.

Keep decisions for each page of an mdoc paper comparison in memory only for that check. Reuse them only for the same paper, page, signed fields, orientation and recognized reading including locations. Recognize equivalent printed labels across supported credentials while respecting the signature coverage of each format. Ambiguous readings require review.

For possible extra text or uncertain lettering over artwork, ask whether it looks like part of the original document. Offer **Looks original**, **Looks added**, and **Can't tell** choices. Separate distant additions with reliable word positions so each gets its own close-up and decision. Label unconfirmed QRed markings separately and keep the standard caption distinct from signed text. Text comparisons retain **No difference**, **Difference found**, and **Can't tell**. Both use the same left-to-right decision meanings and colors; observations do not change the seal authentication result.

For a supported birth certificate with a valid QR signature, automatically read the visible page and compare the displayed signed fields. Show the summary immediately when every displayed field matches by OCR, keeping issuer authorization and credential status visible. Flag changed, unclear and missing values for the same one-at-a-time review. A changed birth year must be located and highlighted on a legible page without requiring a manual crop. Allow manual comparison when the scan contains only the QR or the page cannot be read. A field match establishes neither issuer authority nor whole-page authenticity.

Contract: [SEALING_OCR_ACCEPTANCE](docs/SEALING_OCR_ACCEPTANCE.md).

### BR-06 — Exact-file verification

New outputs receive a final-file receipt or issuance fails. Exact success requires authenticated finished bytes and complete ordered records under the appropriate trusted key. Show signer information directly in the exact-file result without requiring OCR or a review step. Missing or invalid proof cannot produce exact success. Replacement input, cancellation or changed trust revokes prior proof. A key change rechecks an available PDF without replacing the paper or restarting a failed read.

Contract: [FINAL_PDF_RECEIPTS](docs/FINAL_PDF_RECEIPTS.md).

### BR-07 — Readable layout

Prefer automatic placements that keep the QR corner patterns clear of original artwork. Check page-aligned seals under simulated low contrast before accepting them. Prefer recoverable pale watermarks, with verified fallbacks or complete document bundles on appended sheets according to the selected layout. Original sheets carry up to four payload codes and appended sheets up to six. Never silently omit required evidence. Digital preflight does not establish physical print reliability.

Let an issuer preview the PDF and override the document layout on individual pages. A manually positioned square controls where the code prints. The signed evidence still covers the original page in its document. Treat a detected empty box as a suggestion requiring confirmation. Disable manual placement when the signature alone requires multiple codes. Before OCR, identify manual placements and explicit footers that cannot hold the required minimum number of codes. If an explicit placement fails, return the issuer to the affected page with the reason and their choices intact. Let them select an alternative and retry before any download.

Contract: [WATERMARK_READABILITY_REQUIREMENTS](docs/WATERMARK_READABILITY_REQUIREMENTS.md).

### BR-08 — Complete multipage evidence

Support deterministic multipart reconstruction, signed page membership and bounded full-document bundles. Missing, corrupt or conflicting pieces cannot establish complete verification.

Contract: [DOCUMENT_BUNDLES_V5](docs/DOCUMENT_BUNDLES_V5.md).

### BR-09 — Account attestation

Configured Google, Microsoft and Amazon accounts may authorize page commitments and finished-file fingerprints within the fixed five-minute document session. No original PDF, document text or local private key is sent. Unsalted fingerprints and identity metadata are not anonymous.

Contract: [ACCOUNT_ATTESTATION](docs/ACCOUNT_ATTESTATION.md).

### BR-10 — Bounded workflows

Support tall and wide paper in either camera orientation. Adapt the guide to stable page edges and keep capture controls clear of the sheet. Orient photographed text for local reading and review, allow a manual quarter-turn, and keep highlights aligned with the photographed words.

Bound scanner, decompression and OCR resources; support cancellation, retakes and cleanup. Let users dismiss failed scans in the main camera without closing it or triggering another capture. Explain incomplete, uncertain and unauthenticated outcomes. Do not persist document evidence in browser storage or promise forensic erasure.

Contract: [SCANNER_ACCEPTANCE](docs/SCANNER_ACCEPTANCE.md).

### BR-11 — Public format and honest claims

Document the experimental interoperable byte formats, trust boundaries and limitations. The reference implementation is source-available under its current noncommercial license. Do not claim certification, confidentiality, patent clearance, issuer registration/revocation, perfect visual comparison or formal standards conformance.

Contract: [LICENSING_AND_COMPATIBILITY](docs/LICENSING_AND_COMPATIBILITY.md).

## Non-goals and compatibility

QRed is not an encryption mechanism, records custodian, legal authority, certification or revocation service. It does not prevent copying or guarantee detection of every physical alteration. Compatibility may evolve until real deployments require stable backward support; retired post-terminator QR padding is not supported. Physical acceptance requires the separate [print/phone benchmark](docs/PHYSICAL_PRINT_BENCHMARK.md).

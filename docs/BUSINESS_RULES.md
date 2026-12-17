# QRed Business Rules

Use the [BR identifiers](../BUSINESS_REQUIREMENTS.md) for product requirements.
Use these rules to decide what crosses a boundary, which layout applies and
what each verification result permits. The linked specifications define the
formats and algorithms.

## Scope and processing

Choose **Use a private key · offline** before selecting a PDF to keep page
fingerprints on the device. A later switch cannot retract a sent request.

| Operation | Data and timing |
| --- | --- |
| Local sealing or verification | Prepare PDFs, extract text and generate QR codes in the browser. Both verifiers scan and check files and camera frames locally. No document-processing backend is required. Service worker installation and updates cache both verifiers and their public resources. The review lives only in the open tab. |
| [Offline release](DEPLOYMENT.md#verify-an-offline-release) | Sign the public app, registry files and software bill of materials together. The index describes the exact included data. Source-specific limits still apply. Exclude local keys, labels, document data and individual lookups. |
| [Ethereum wallet](USER_GUIDE.md#ethereum-wallet-signing) | Choosing this method before the PDF skips account preparation. Share the signer address, chain ID, time, counts, size and digests with the selected wallet. Publish the address and chain ID in each seal. Check both signatures locally. |
| [Account sign-in preparation](ACCOUNT_ATTESTATION.md) | Choosing a PDF can send deterministic, unsalted SHA-256 page commitments to QRed’s Worker before provider selection. Access to requests can reveal repeats or permit guesses about known content. |
| Account signing | Each document needs an online provider and Worker. The Worker receives account metadata and, at finalization, the file fingerprint, byte length and original and final page counts. Filenames and raw document roots stay local. Complete [finalization](FINAL_PDF_RECEIPTS.md#issuance) before session cleanup. Polling and retries never extend the deadline set at session creation. |
| [Online key lookup](EXTERNAL_KEYS.md) | Get consent for each request. The named host may infer the issuer and check time from the requested identifier and connection metadata. |
| [Remembered key](EXTERNAL_KEYS.md#remembered-public-keys) | **Finish & clear** keeps deliberately saved public keys and labels. It ends the temporary lookup result. |

## Evidence and signatures

- Flatten supported form fields in the signing snapshot before extraction. Stop on unsupported forms, inconsistent appearances or missing required fonts. Output flattening depends on the [layout](#pdf-layout).
- Trim trailing whitespace on each text line. Collapse consecutive blank lines and drop leading and trailing blank lines. Canonical text alone cannot preserve appearance.
- Add confidently recognized image lettering to embedded text. Sign qualifying native-line misreadings and positions. A second independent pass on eligible pages captures disputed or unassigned words. For this optional evidence, apply the [page evidence budget](PAGE_REFERENCES.md#budget-and-representation) and [compact observation format](PAGE_REFERENCES.md#binary-body-format-3-compact-ocr-observations). Without recognized lettering, use visual or explicit blank evidence.
- [Local seals](COMPACT_SEALS_V3.md) omit freeform issuer names. Display the first eight SHA-256 bytes of the public key as 16 lowercase hexadecimal characters. Never embed a private key.
- A v4 account seal binds the page commitment to the authority key ID, provider, profile name, email, provider-scoped identifier and server time. Anyone with a copy can recover signed evidence. Neither compression nor signing encrypts it.

## QR transport and compatibility

| Decision | Rule |
| --- | --- |
| Message | Put one record or chunk in one ordinary byte segment. Keep navigation separate. Never store application data after the terminator. |
| Capacity | Count the chunk header toward the 2,953-byte limit for version 40-L. Follow the [chunking rules](COMPACT_SEALS_V3.md#multiple-qrs-for-one-page) and [versioned prefixes for copyable strings](COMPACT_SEALS_V3.md#qr-size-recovery-and-copyable-strings). |
| Encoding | The UI selects [automatic compression](GZIP_SEALS.md). The API also allows explicit selection. |
| Collection | Use indexes and the digest to reconstruct the record. Ignore identical duplicates. Reject conflicts. |
| Migration | Re-seal retired padding-format QR images. Deploy the sealer and both verifiers together. Refresh offline copies. |

Rectangular cells and reconstructed quiet zones are experimental. See
[QR compatibility](LICENSING_AND_COMPATIBILITY.md) for generic camera and
JIS/ISO limitations.

## PDF layout

Pages inherit the document layout until overridden. Apply an automatic
fallback only if the chosen layout permits it.

| Layout | Placement decision |
| --- | --- |
| **Watermarks** (default) | Preserve page dimensions. If the navigation QR fails, try a text instruction alone. If neither works or a seal cannot fit readably, keep readable watermarks and append a [complete document bundle](DOCUMENT_BUNDLES_V5.md). |
| **Separate seal pages** | Leave selected originals unmarked. Bundle every signed page. Collect all pieces in any order. |
| **Watermarks with footer fallback** | On text pages, use [verified watermark retries](WATERMARK_READABILITY_REQUIREMENTS.md#requirements-and-objective-acceptance-criteria) before a footer. Use footers on image-only and blank pages. |
| Explicit footer | Place one to four codes. Extend Letter to Legal or shrink content to reserve space. Report affected pages. |
| Page-specific watermark | Require readable placement on that page. |
| [Manual square](WATERMARK_DECODING.md#manual-squares-in-the-page-editor) | Fit the entire signed record into one visible or pale code at the requested size and position. A visible square needs blank space. |

Apply [document-wide margins and navigation preflight](WATERMARK_DECODING.md#automatic-encoding-and-placement).
Every document needs a visible verification instruction. The navigation QR
opens qred.org. It is optional over a watermark and required on the first-page footer and each
appended sheet. Never silently add sheets to an original-page-only layout.

If any layout permits a footer, flatten supported form fields throughout
the output. Otherwise preserve the validated fields. Count only originals
for signed page totals and account attestations. The [final receipt](FINAL_PDF_RECEIPTS.md)
covers every output page including seal sheets.

## Verification and trust

Prefer the main rear camera at 1×. Use the page guide and bounded worker
attempts. Reserve longer refinement for selected images or explicit photos.
Allow cancellation. Camera features vary by browser.

| Seal result | Meaning |
| --- | --- |
| **INCOMPLETE** | Chunks are missing. |
| **ERROR** | Input is malformed or unsupported, or decoding failed. |
| **UNVERIFIED** | A trusted key is unavailable, including an unknown account authority. |
| **INVALID** | The signature or digest failed, or the pieces conflict. |
| **VALID** | The selected key verifies the reconstructed evidence. Check the signer and the paper separately. |

Use signed page positions, page counts and the shared document root to detect
mixed documents. A complete check requires every page.

Confirm a local key, wallet address and chain ID, or identifier independently. An untrusted sender cannot
establish trust by supplying a key. Account seals select a bundled authority
key by ID. Offline copies learn of key changes only after an update.

Start a fresh check for each PDF. Keep the manually selected key. Discard
previous file proof on clear or page exit. For **Exact sealed PDF — unchanged**,
preview only the [authenticated bytes](FINAL_PDF_RECEIPTS.md#result-and-scope).
A missing receipt may indicate an older file or removal. Without a supported
receipt, [compare content](FINAL_PDF_RECEIPTS.md#lifecycle-and-fallback).
A content match cannot establish exact-file success.

## Security and disclosure boundaries

QRed offers no public issuer registration, live revocation, legal identity
proofing or protection after key compromise. Public code and tests establish
neither security certification nor CJIS approval or suitability for regulated
records. Keep [privacy](../frontend/public/privacy.html),
[data deletion](../frontend/public/data-deletion.html),
[terms](../frontend/public/terms.html) and [security](../frontend/public/security.html)
aligned with changes to data handling, identity, transport and compatibility.

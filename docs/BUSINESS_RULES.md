# QRed Business Rules

See [Compact local seals](COMPACT_SEALS_V3.md),
[account attestations](ACCOUNT_ATTESTATION.md), [final PDF receipts](FINAL_PDF_RECEIPTS.md),
and [watermark recovery](WATERMARK_DECODING.md) for protocol details.

## Scope and processing

1. QRed embeds signed document evidence in printed QR seals so recipients can recover it and compare it with a document.
2. PDF preparation, text extraction, QR generation, scanning and verification happen in the browser. No document-processing backend or app installation is required.
3. Local-key sealing works offline after required resources load. Optional account sealing requires an online provider and QRed Worker attestation for each document.
4. With account signing available, choosing a PDF can send deterministic, unsalted SHA-256 page commitments to the QRed Worker before the user selects a provider. Choose **Private key (offline)** first to avoid this. Account sealing also sends account metadata and, at finalization, the finished-file fingerprint, byte length and original and final page counts. PDF bytes, filenames, extracted text and the raw document root stay on the device. A party with access to requests could correlate fingerprints or test guesses about known contents.
5. Google, Microsoft and Amazon are independently configured. Document-bound sign-in sessions expire five minutes after creation; polling and retries do not extend that deadline.
6. [Online key lookup](EXTERNAL_KEYS.md) requires consent for each request to the named host. The requested identifier and connection metadata can reveal the issuer and time of a check. Keep document files, page text, signatures and key files on the device.
7. Explicit offline preparation saves the current verifier page and its public resources. A new check can start after an offline reload while the browser retains those files. An active review lasts only in its tab.

## Evidence and signatures

1. The UI prepares one selected PDF at a time. Supported form fields are flattened before extraction; unsupported forms, inconsistent appearances and missing required fonts stop sealing.
2. Text canonicalization removes trailing whitespace, collapses repeated blank lines and removes leading/trailing blank lines. It does not preserve every visual feature of the source PDF.
3. Before sealing, local OCR adds confidently readable image lettering to embedded PDF text. Qualifying native-line misreadings and line positions are required signed evidence. A second independent pass on eligible pages captures disputed or unassigned words (not all matching OCR words), with confidence, location and exact image hashes. This optional baseline may be omitted under documented bounds or layout constraints; compact format 3 preserves the same logical observations when smaller after compression. Verification recognizes pixels independently before comparison. Pages without recognized lettering use visual or explicit blank evidence. See [page references](PAGE_REFERENCES.md) for evidence selection, bounds and fallback.
4. Local seals use Ed25519 (v3, default), ML-DSA-65 (v6, multiple QR codes) or ML-DSA-44 (v7, one or more codes). Placement retries preserve the signing algorithm. The verifier requires the key type specified by the record version. Account-backed v4 seals bind a page commitment to provider identity, authority key ID and server time. Their signature is checked with a bundled trusted authority key.
5. Multipage seals include signed page position/count and a shared document root. These support grouping and detection of mixed documents; they do not prove every printed page is present until collection is complete.
6. A key ID is eight SHA-256 digest bytes, displayed as 16 lowercase hexadecimal characters. Private keys are never included in seals.
7. Local seals omit a freeform issuer name and may carry a signed public key identifier. Account seals include provider, profile name, email, provider-scoped account identifier and attestation time. Anyone with a copy can recover this evidence; compression and signing do not encrypt it.
8. After all PDF rendering, new outputs receive a separate final-file signature binding the complete finished bytes and ordered page records. The receipt uses the same algorithm and key as the printed records. Account finalization derives the expected record binding from the original session and completes before cleanup within its existing five-minute deadline. Failure stops the download; it does not silently produce a receipt-free new output.

## QR transport and compatibility

1. Each payload QR contains one ordinary byte segment with a binary record or chunk. It contains no navigation URL, and no application data follows the QR terminator.
2. Version 40-L holds at most 2,953 message bytes, including any QRed chunk header. Chunk indices and a record digest support reconstruction; duplicate identical scans are harmless, but conflicting chunks are rejected.
3. Automatic encoding compares plaintext and zlib by QR count, then payload bytes, preferring plaintext on a tie. It tries gzip if zlib compression is unavailable. Explicit compression remains an API option; the UI uses automatic selection.
4. Copyable seal strings identify the transport version, including QRED6 for ML-DSA-65 chunks and QRED7 for ML-DSA-44 records and chunks. QR images using the retired post-terminator padding layout are not supported and must be re-sealed. Deploy the stamper and both verifier routes together and refresh offline copies.
5. A separate navigation QR opens qred.org from the first stamped page or an appended seal sheet. It is required in first-page footer layouts and optional over a watermark. Every sealed document includes a visible verification instruction.
6. Rectangular watermark cells and reconstructed quiet zones are experimental geometry for QRed's scanner. Standard message encoding is not a claim of full JIS/ISO symbol conformance or generic-camera readability. See [licensing and compatibility](LICENSING_AND_COMPATIBILITY.md).

## PDF layout

1. An original physical sheet carries up to four payload QR codes. An appended seal sheet carries up to six. Automatic watermark placement initially uses one symbol or exactly four balanced pieces. Explicit footer layouts may use one through four codes.
2. **Watermarks with footer fallback** first tries rectangular watermarks on text pages at 10% black. If recovery fails, retry the same full-page geometry once at 13% black before trying verified square fallbacks and a footer when needed. Every watermark attempt must pass the same exact-payload and simulated-print checks. In this layout, image-only and blank pages use footers.
3. Full-page watermarks share one physical margin across the document: 54 points by default, reduced to 36 points when any original rendered page has at least four square points of visible ink within half an inch of an edge. For wider margins, also prefer 36 points when it clears obstructed QR finders across the document. Navigation panels and square fallbacks retain 54-point clearance. Keep navigation marks clear of the finders.
4. A navigation overlay must avoid original page marks and keep its own quiet zone. Both the navigation code and all signed chunks must pass clean and softened/shaded recovery checks. If it fails, try the text-only instruction before a footer.
5. Watermarks preserve original page dimensions. Footer fallback extends Letter to Legal or shrinks other page contents to reserve space; the UI reports affected pages.
6. Never omit a required chunk or silently add overflow pages to an original-page-only layout. Footer and watermark-only layouts enforce the four-code limit per original. Preflight demonstrates recovery under tested conditions, not guaranteed printer/camera reliability.

7. The default **Watermarks** layout appends a compressed bundle of all signed pages if any seal cannot be placed readably on its original. **Separate seal pages** leaves the selected originals unmarked. Each appended code carries its piece index inside the QR. Only the sheet is labeled. At most six codes share a sheet and fewer codes use larger squares. Adjacent codes share four-module quiet zones, with the bottom page margin providing the final row's quiet zone and no footer. All pieces are required, in any scan order. Individual page signatures remain authoritative. Only originals count toward signed page-record totals and per-page account attestations. The final-file receipt covers every output page, including seal sheets. In hybrid mode a readable watermark stays on the original even if its optional navigation instruction cannot fit. Every appendix sheet has the verifier address and navigation QR.
8. A page inherits the document layout until the issuer overrides it. A page-specific watermark requires readable on-page placement. A manually placed visible or pale square must carry the entire signed page record in one code at the selected position and size. The visible square needs blank space. Changing these settings keeps the page in the same document and never limits evidence to the square. If placement fails, let the issuer revise the affected pages and retry. Only layouts offering a fallback may switch to it automatically.
9. If any page uses a layout that can add a footer, flatten supported form fields throughout the output. Otherwise retain the original fields after validating the signing snapshot.

## Verification and trust

1. Both verifier routes read camera frames, selected photos and PDFs locally. Reconstructed evidence still needs signature verification.
2. **INCOMPLETE** means chunks are missing; **ERROR** means malformed/unsupported data or a decoding failure; **UNVERIFIED** means no trusted key is available. Invalid signatures or conflicting seal sets cannot produce **VALID**.
3. **VALID** means the reconstructed signed evidence verifies with the selected key. It does not automatically authenticate every visible mark, prove legal identity or establish organizational signing authority.
4. Recipients confirm the local issuer public key or its public identifier through a trusted channel. A lookup shows where the key was published. An unknown organization remains unconfirmed. Account seals select a bundled authority key by ID. An unknown authority remains unverified; a key embedded by an untrusted sender would not establish trust.
5. There is no public issuer-registration service or live revocation service. Offline copies cannot learn about changed trust keys until updated.
6. Recipients compare signed text and visual references with the document. OCR and lossy images can miss changes; altering paper while leaving its QR intact does not itself invalidate the QR signature.
7. Live scanning prefers the main rear camera at 1×, uses a page guide and bounded worker attempts, and leaves lengthy refinement to selected images or explicit photo capture. Photo recovery is cancellable. Hardware support varies by browser.
8. **Exact sealed PDF — unchanged** requires a valid final-file receipt, the complete authenticated ordered page records from that upload, and the same verification key for both. It uses the authenticated file for its preview and finishes without OCR or review items. This proves issued bytes and saved appearances, not source OCR correctness, truthful statements, or identical interactive behavior in every viewer.
9. Opening a whole PDF starts a fresh document check while preserving the manually selected key. File or photo replacement, key changes, cancellation, clearing and page disposal revoke previous file proof. Missing or unsupported receipts retain content comparison. Invalid receipts never produce exact success. A content match cannot upgrade to an exact-file result. Removing a receipt is not always distinguishable from a legacy file.
10. Online lookup results last only for the current check. After a local QRed seal verifies with an imported or published key, the reader can separately [save the public key](EXTERNAL_KEYS.md#remembered-public-keys) with a label in this browser. **Finish & clear** keeps saved keys. Each later check must verify the signature again. A remembered match gives no evidence of current publication or signing authority.

## Security and disclosure boundaries

QRed does not provide confidentiality, legal identity proofing, authorization,
protection against copying, or protection after signing-key compromise. It is
not represented as CJIS-approved or generally suitable for regulated records.
Public code and tests support evaluation; they are not security certification,
patent clearance or proof of physical print reliability.

The [privacy](../frontend/public/privacy.html), [data deletion](../frontend/public/data-deletion.html),
[terms](../frontend/public/terms.html), and [security](../frontend/public/security.html)
pages describe the public service boundaries. Keep them aligned with changes
to data handling, identity, transport and compatibility.

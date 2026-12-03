# Exact-file PDF verification experiment

Status: investigation after [PR #276](https://github.com/greyphilosophy/QRed/pull/276),
merged December 3, 2026. The experiment starts from main commit
`80e28db83396bacd71cc9ba5fcb0df770e9c7b00`.

This is a local-key proof of concept under
[`frontend/scripts/exactPdfReceipt`](../frontend/scripts/exactPdfReceipt/).
It is not imported by the application. It does not change the deployed sealing
format, either verifier screen, account attestations, or printed QR records.

## The problem

An unchanged delivered PDF can authenticate all of its QR records and still
produce OCR review items. The existing signature covers the extracted page
evidence and its metadata; it does not cover the final PDF file bytes.
[`verifyPageEnvelope`](../frontend/src/qredVerifier.js) computes `page_hash`
from that evidence body.

A private regression reproduced this distinction:

| Observation | Result |
| --- | --- |
| Delivered PDF versus the file actually verified | Byte-for-byte identical |
| Printed QR payloads recovered | All four, exactly |
| Signature and metadata authentication | Valid |
| Reviews caused by QRed's own navigation marking | Zero |
| Remaining content/artwork reviews | Three |
| Image used for source OCR | 1836 × 2376 pixels |
| Image used for verification OCR | 1224 × 1584 pixels |

Fresh renders reproduce the saved OCR inputs. At equal rendering scale, pale
watermark ink also changes pixels in each disputed region. Two verification
runs have identical input pixels and identical first-pass OCR results. These
reviews are reproducible sensitivity to different input images, rather than
random OCR changes on identical images.

Comparable OCR confidence is insufficient evidence of equality. In one
disputed digit, the original and verification confidences are 93 and 89, but
the recognized digits differ. The original confidence values are available in
the diagnostic trace, not in the current signed alternate-reading format.
Private documents, images, recognized strings, and coordinates are excluded
from this experiment's repository artifacts.

## Proposed decision rule

For a newly issued digital PDF, authenticate the **finished file**, after all
watermarks, navigation marks, layout fallbacks, and appended seal sheets exist.
An authenticated final-file receipt can establish that the uploaded file is
unchanged even if the source OCR was imperfect.

The intended result is **“Exact sealed PDF — unchanged.”** It means the file
matches an issuance by the selected trusted signing key. It does not establish
that every OCR reading is correct, that the document's claims are true, or that
all PDF viewers will show identical interactive behavior.

The first integration can preserve QR discovery and page-record verification:

1. Read the uploaded PDF bytes and retain that exact input generation.
2. Find and strictly validate a supported final-file receipt.
3. Recover and authenticate the complete ordered page-record set using the
   existing trust policy.
4. Check the receipt signature, whole-file digest, length, signing-key binding,
   and commitment to those records.
5. Render the authenticated PDF bytes and report the exact-file result without
   invoking OCR comparison or presenting content review tasks.

The minimal receipt commits to page records but does not contain them. Skipping
OCR is therefore separate from skipping QR discovery. A future embedded record
bundle, itself covered by the file signature, could avoid QR scanning too; that
is outside this proof of concept.

An absent receipt retains the existing comparison path. In this bounded parser,
`absent` means no recognized current terminal receipt; it does not establish
that a file was originally issued without one. For example, stripping a receipt
or appending a new revision can remove it from the recognized terminal position.
A recognizable malformed current receipt is invalid. The prototype also uses
`invalid` for an unsupported size, header or trailer; that status alone must
not be displayed as proof of tampering or proof that a receipt was present.
Neither result can produce the exact-file status, even if ordinary content
comparison passes.
A re-saved file,
changed metadata, added annotation, edited field, reordered page, or appended
PDF revision leaves this exact-file path. Content comparison may still be
useful, but it cannot restore the claim that the file is unchanged.

## Signing the final file

Let `B` be the complete finalized PDF before the receipt is inserted. The
experimental signature uses a new domain, distinct from existing page seals,
and binds a SHA-256 digest of `B`, its byte length, the ordered page-record
commitment, and its signing context. A single canonical ASCII comment carries
the receipt immediately before the terminal `startxref` block.

The verifier removes exactly that bounded canonical comment to reconstruct
`B`. Every other byte participates in the digest. It must not trim whitespace,
repair the file, ignore trailing bytes, accept alternate encodings, search
backward for an earlier successful receipt, or allow a sender to select
arbitrary excluded byte ranges. The authenticated `B` is the rendering input.

PDF comments are ignored for lexical processing, which makes a comment a
possible nonvisual carrier. This does not certify the experimental format as a
standard PDF digital signature. See the PDF Association's
[syntax errata, section 7.2.4](https://pdf-issues.pdfa.org/32000-2-2020/clause07.html).
The experiment deliberately supports the exact output grammar of the pinned
PDF writer, rather than claiming to accept all valid PDFs.

Rejecting unchecked suffixes and incremental revisions is essential. Standard
PDF signatures have explicit coverage rules, and validators that ignore
unsigned updates have been vulnerable to signature wrapping and incremental
saving attacks. See the PDF Association's
[signature coverage errata](https://pdf-issues.pdfa.org/32000-2-2020/clause12.html)
and [analysis of signature attacks](https://pdfa.org/recently-identified-pdf-digital-signature-vulnerabilities).

A key carried inside the document cannot establish its own trust. The
experiment requires an external trusted public key and independently verified
page records. Receipts transplanted onto different PDF bytes, another issuer's
key, and mixed document records must fail. An identical copy of an issued file
remains valid. Existing v3/v4 printed records need no additional QR payload bytes
for this approach.

## Account-backed sealing needs a separate finalization protocol

The local-key path retains the key in the browser and can sign after
[`finishPdfSeal`](../frontend/src/pdfClientSeal.js) renders the complete file.
The existing account path cannot simply reuse its page attestations for this
purpose: [`attestPagesWithAccount`](../frontend/src/accountSealing.js) calls the
provider's `/finish` endpoint in `finally`, before `prepared.finish` renders the
PDF. The account authorization deadline is five minutes from the original
session start; retries cannot extend it.

Two designs deserve evaluation before account support is implemented:

| Design | Benefit | Required work and limitation |
| --- | --- | --- |
| Authority signs a final digest before session cleanup | Reuses the current authority trust anchor | Add a domain-separated finalization endpoint; bind the existing identity, timestamp, authority key and original source commitments; derive the expected record commitment server-side; defer cleanup until finalization. Final rendering must finish within the original five-minute deadline. |
| Authority certifies an ephemeral finalization public key before cleanup | Allows final rendering and signing after the account session ends | Bind the delegated key to the same identity and source commitments; add a bounded certificate format and verification path; keep the local private key transient. This introduces additional protocol complexity. |

Neither design sends PDF bytes or extracted text to the authority. A finalization
request can contain bounded digests, lengths, and signed context. As with the
current client-prepared commitments, the authority does not independently
inspect the PDF; it authenticates the account's bound assertion.

Sharing an authority key across accounts is not enough to bind a final-file
receipt to the right account. The Worker must verify the original session and
derive the expected record binding instead of accepting arbitrary submitted
record identifiers. Expired authorization must remain expired.

## Product boundaries

The current code retains page captures rather than the uploaded PDF bytes. The
minimum integration has these shared boundaries:

| Boundary | Required change |
| --- | --- |
| `PdfSealInput.openFile()` | Synchronously create an upload generation, revoke the previous file proof, retain an immutable byte snapshot, and set a pending gate before any QR callbacks. |
| `scanPdfSeals()` and `verifySealCollection()` | Recover and authenticate an upload-local record set; do not substitute the whole mixed-document session or depend on adding a previously unseen seal. |
| Exact-file coordinator | Bind the complete records and current trusted key to those same uploaded bytes; discard late results after file, session or trust changes. |
| `withPdfDocument()` / `renderPdfPage()` | Render the successful helper's immutable `verifiedFile`, rather than an old PNG that shares a record ID. |
| `pageTextChecks` and `PhotoTextVerification` | Hold OCR while exact checking is pending, and represent successful file authentication as its own completion state. Do not fabricate an OCR match or OCR confidence. |
| `mountPdfSealInput` / `verifier.html` | Apply the same lifecycle and result semantics to the standalone verifier as to the React homepage. |

The current PDF scan-busy state does not pause the OCR queue: its existing pause
inputs are camera scanning and record verification. Therefore merely checking
the receipt after scanning would not reliably prevent OCR from starting.
Also, a new PDF currently replaces an old page capture only when a matching QR
arrives. A zero-QR replacement must revoke an earlier exact-file result at
selection time, rather than waiting for its first recovered seal.

Exact-file success must belong to the current uploaded bytes and current trust
selection. Changing the file, selecting a photo, replacing a page image,
changing a key, clearing, cancelling, or disposing a verifier must invalidate
pending results and any cached proof. A matching page record ID alone cannot
authorize a replacement file.

Seal-sheet layouts deliberately retain live form fields in the delivered PDF.
The file proof authenticates the issued bytes and saved appearances. It does
not authorize later field changes or establish that scripts, external
resources, or every viewer produce the same display. Use the existing viewer
policy and render the authenticated snapshot.

Legacy sealed PDFs cannot gain an authenticated final-file receipt from a
verifier's observation that they look plausible. They must continue through
existing verification, or be issued again by an authorized signer. Photographs
and printed copies continue to need QR recovery and content comparison.

## Validation and remaining implementation

The final opt-in suite passes **25 tests**. It uses two invented source pages,
real independently verified QRed signatures, and the production renderer's
appended seal sheet. It is not a full source-OCR or browser/UI acceptance test.

| Check | Observed result |
| --- | --- |
| Unchanged issued PDF | Exact-file proof succeeds and returns the original finished bytes |
| Added bytes | 195, with no additional printed QR payload |
| Text edits, reordered/added pages, same-length byte edits | Rejected from exact-file success |
| Receipt transplanted onto altered bytes, wrong key, altered record set | Rejected from exact-file success |
| Genuine incremental PDF edit, including a canonical newline-free ending | Rejected from exact-file success |
| Malformed/duplicate/displaced terminal receipt and unsupported trailing bytes | No exact-file success |
| All three pages, original versus receipt-bearing versus authenticated body | Identical rasters within PDF.js and independently within Poppler |
| Cancellation and caller-buffer mutation | No stale result or substituted render input |

One local sample on the 21,241-byte finished fixture took approximately 10 ms
to attach the receipt and 14 ms to verify it, including PDF page-count parsing.
These timings exclude QR recovery and are not end-to-end application benchmarks.
The helper does not call OCR; no fabricated OCR counter or browser acceptance
result is reported.

A separate private regression was newly issued a receipt with its published
fixture key. All four previously recovered QR strings matched the saved printed
set and were freshly verified into one authenticated page record. The new copy
matched, reconstructed the finished PDF byte-for-byte, and rendered identically
under Poppler. A visible edit carrying the old receipt failed. This probe did
not invoke OCR or modify the existing source artifacts. It demonstrates new
test issuance, not retroactive proof for a receipt-free file; private probe
inputs and outputs remain outside the repository.

Run the isolated suite from `frontend/`:

```sh
npx vitest run --config scripts/exactPdfReceipt/vitest.config.mjs
```

It requires the repository's JavaScript dependencies, Python with `pypdf`, and
Poppler's `pdftoppm`. The optional suite is outside default test discovery.
Generated fictional PDFs, images, and measured `summary.json` are ignored;
the [experiment README](../frontend/scripts/exactPdfReceipt/README.md) describes
the bounded format and reproduction details.

Before enabling the proposed result in the product, integrate both verifier
routes with the same proof lifetime; add UI acceptance cases for unchanged and
edited files, late async completion, key changes and mixed file/photo sessions;
and separately specify and test account finalization. The experimental comment
format must remain explicitly versioned and unsupported by production until
that work is reviewed.

# Final PDF receipts

QRed signs both its page evidence and the finished digital PDF. The page records
continue to use the existing printed v3/v4 QR formats. A separate final-file
receipt allows an unchanged digital output to finish verification without OCR
or content review.

## Result and scope

**Exact sealed PDF — unchanged** means the complete issued PDF and the ordered
page records from that upload authenticate with the appropriate trusted key.
The preview uses the immutable authenticated PDF body. This covers all output
pages, watermarks, navigation panels, graphics and appended seal sheets.

The claim is issued bytes and saved appearances. It does not establish that the
source OCR transcribed every word correctly, that the document's claims are
true, or that interactive fields, scripts and external resources behave
identically in every PDF viewer. An identical copy of an issued file remains
valid. Re-saving, changing metadata, annotating or editing a field changes the
bytes and leaves this exact-file path.

The receipt is QRed-specific. It is not an Acrobat/PAdES signature. It does not
add data to any printed QR symbol or change the page appearance.

## Issuance

All source extraction, OCR, page signatures, watermark retries, footer/layout
fallbacks and appended-sheet decisions finish before the file receipt is
created. Let `B` be the resulting complete PDF bytes. The signature binds a new
domain, a fixed header, and `SHA256(B)`.

Local signing uses the same externally verifiable key as the v3 page records.
Account signing uses a new finalization operation inside the same v4 authority
session. It sends a digest, byte length and page counts rather than PDF bytes
or text; the authority derives the expected page-record binding from the
original authenticated session. See [account attestations](ACCOUNT_ATTESTATION.md).

The browser independently verifies the final signature before downloading the
output. A signing/finalization failure stops the download instead of silently
returning a new file without a receipt.

## Canonical encoding

One ASCII comment is inserted immediately before the terminal `startxref`
block. The supported writer profile uses LF separators, a canonical positive
decimal cross-reference offset and `%%EOF` at the actual end of the file.
All existing object and cross-reference offsets remain unchanged.

The comment starts with `%QRED-FINAL-PDF-1 `, followed by 162 canonical unpadded
Base64URL characters and one LF. Its 121 decoded bytes contain:

| Byte offsets | Field |
| --- | --- |
| 0 | Signing mode: 3 for local key, 4 for account authority |
| 1–8 | Signing-key identifier |
| 9–16 | Byte length of `B`, unsigned big endian |
| 17–20 | Number of original authenticated page records |
| 21–24 | Total final PDF pages, including seal sheets |
| 25–56 | SHA-256 commitment to ordered page signatures |
| 57–120 | Ed25519 signature |

The final signature domain is `QRed final PDF receipt v1` followed by a zero
byte. Its message then contains the full 57-byte header and the 32-byte digest
of `B`. Every header field, including the local/account mode, is authenticated.

The record commitment uses `QRed final PDF ordered page records v1`, a zero
byte, a four-byte big-endian count, and the ordered fixed-width 64-byte page
signatures. It binds the particular signing iteration as well as page order.
Changing QR transport chunks does not change those signed records.

The comment adds **181 bytes**. Issuance reserves that space within the
128 MiB input/output profile. Base64URL encoding and signature encoding are
strict; external key files retain the application's existing accepted key
formats and are normalized to key bytes.

## Verification and trust

Inspection copies the upload before asynchronous work and returns an opaque
candidate, not a verified verdict. Verification reconstructs `B` by removing
exactly the canonical comment and requires exact re-embedding to reproduce the
uploaded bytes. It hashes every other byte without trimming, repairing,
reserializing, accepting suffixes or searching older revisions for a signature
that happens to pass.

The verifier requires the complete independently authenticated page records
from this upload. Records must share the correct mode, key, document root,
timestamp and ordered page count. Account records also require authenticated,
matching provider identity. Their signature commitment must match the receipt.
The parsed final page count must match the signed count.

Local receipts use the selected external public key. Account receipts use the
bundled authority key identified by the authenticated record context. A key
inside an untrusted document cannot establish its own trust. A receipt valid
under another selected key must not be described as file tampering merely
because the current trust selection is different.

The minimal receipt commits to records but does not carry them. Optical QR
recovery remains part of the PDF path. It is OCR and the human review queue
that exact-file success can bypass.

## Lifecycle and fallback

Opening a whole PDF starts a new check while retaining the selected trusted
key. Inspection, optical recovery, record authentication and receipt checking
share an upload generation and cancellation signal. No page enters the OCR
queue while that decision is pending. Successful proof publishes an explicit
file result and renders the authenticated PDF, with no fabricated OCR match.

File replacement, photo/camera replacement, key changes, cancellation, clearing,
page exit and component disposal invalidate earlier proof. A filename or QR
record ID alone cannot identify the uploaded bytes. Late asynchronous results
must be discarded after the upload/session/trust generation changes.

Absent, unsupported, untrusted and invalid outcomes are distinct. Unsupported
legacy grammar does not by itself establish tampering. `absent` means no
recognized current terminal receipt, not proof that the file never had one.
Removing a receipt or appending a new PDF revision may leave no recognized
receipt; it can never result in exact-file success. Permanently requiring a
receipt would need an authenticated requirement or external policy.

Fallback retains the untouched uploaded PDF for the existing content-comparison
path. It never renders a stripped or repaired file as authenticated after a
failed proof. Content-comparison success cannot be relabeled exact-file success.
Older sealed files and photographs continue to work through content comparison.

Explicit offline preparation loads the text reader, PDF reader, workers, and
versioned public PDF fonts, character maps and image decoders before reporting
readiness. A bounded resource manifest supplies expected sizes and hashes;
public-resource cache writes must finish before preparation succeeds. This
allows a recipient's first PDF to work offline without a previous sealing run
having loaded those dependencies. Preparation does not recognize a document,
and ordinary camera OCR preparation remains separate.

## Validation

Focused format and PDF tests cover byte/record/trust binding, local/account
mode, canonical encoding, malformed receipts, appended and incremental data,
file edits, page order/count, cancellation and immutable output. PDF sealing
tests check actual downloaded output rather than an in-memory page signature
alone.

Worker and client tests exercise all providers, cross-account substitution
under the same authority key, changed commitments, malformed request fields,
fixed deadlines during asynchronous work, cleanup and finalization failures.
The real-cookie Chromium account bridge checks that finalization occurs after
page attestations and before cleanup, transmits only the allowed fields, and
verifies the resulting file offline.

The two production verifier routes have browser acceptance coverage for intact
and altered downloads, zero recognition calls on exact success, replacement
invalidation and offline operation. The existing OCR acceptance suite removes
only the new receipt from its unchanged controls so that its comparison tests
remain meaningful. See [sealing through OCR acceptance](SEALING_OCR_ACCEPTANCE.md).

Protocol background: PDF comments are lexical whitespace in the
[PDF Association syntax errata](https://pdf-issues.pdfa.org/32000-2-2020/clause07.html).
Complete-file coverage and careful handling of incremental revisions are
important in [PDF signature validation](https://pdfa.org/recently-identified-pdf-digital-signature-vulnerabilities).

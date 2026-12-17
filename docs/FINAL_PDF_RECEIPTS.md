# Final PDF receipts

QRed signs both its page evidence and the finished digital PDF. A separate
final-file receipt allows an unchanged digital output to finish verification
without OCR or content review. The receipt uses the same algorithm and key
as the signed page records.

## Result and scope

**Exact sealed PDF — unchanged** means the complete issued PDF and the ordered
page records from that upload authenticate with the same signing key.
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
domain, the header fields and `SHA256(B)`.
[Wallet signing](COMPACT_SEALS_V3.md#ethereum-wallet-seals) requests a second
typed signature after the root signature regardless of page count.

Local signing supports [v3 Ed25519, v6 ML-DSA-65, v7 ML-DSA-44, experimental v8 and v9 FALCON-MRM and vA ECDSA-P256](COMPACT_SEALS_V3.md).
Account signing uses a new finalization operation inside the same v4 authority
session. It sends a digest, byte length and page counts rather than PDF bytes
or text; the authority derives the expected page-record binding from the
original authenticated session. See [account attestations](ACCOUNT_ATTESTATION.md).

The browser independently verifies the final signature before downloading the
output. A signing/finalization failure stops the download instead of silently
returning a new file without a receipt.

## Canonical encoding

The writer inserts one contiguous block of ASCII comment lines immediately
before the terminal `startxref` block. It uses LF separators, a canonical
positive decimal cross-reference offset and `%%EOF` at the actual end of
the file. All existing object and cross-reference offsets remain unchanged.

| Receipt | Signing mode | Prefix on each line | Lines | Data characters per line | Decoded bytes | Added bytes |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| v1 | 3 (local Ed25519) or 4 (account Ed25519) | `%QRED-FINAL-PDF-1 ` | 1 | 162 | 121 | 181 |
| v2 | 6 (local ML-DSA-65) | `%QRED-FINAL-PDF-2 ` | 22 | 204 | 3,366 | 4,906 |
| v3 | 7 (local ML-DSA-44) | `%QRED-FINAL-PDF-3 ` | 17 | 204 on lines 1–16, 39 on line 17 | 2,477 | 3,626 |
| v4 | 8 (local FALCON-MRM-1024) | `%QRED-FINAL-PDF-4 ` | 17 | 204 on lines 1–16, 118 on line 17 | 2,536 | 3,705 |
| v5 | 9 (local FALCON-MRM-512) | `%QRED-FINAL-PDF-5 ` | 9 | 204 on lines 1–8, 112 on line 9 | 1,308 | 1,915 |
| v6 | 10 (local ECDSA-P256) | `%QRED-FINAL-PDF-6 ` | 1 | 162 | 121 | 181 |
| v7 | 11 (Ethereum wallet) | `%QRED-FINAL-PDF-7 ` | 1 | 163 | 122 | 182 |

Encode the whole receipt as canonical unpadded Base64URL, then split the text
in order. Each line consists of the prefix including one trailing space,
the exact number of data characters, and one LF. Issuance reserves the
applicable added bytes within the 128 MiB file limit. The decoded receipt
uses this layout.

| Byte offsets | Field |
| --- | --- |
| 0 | Signing mode matching the receipt version above |
| 1–8 | Signing-key identifier |
| 9–16 | Byte length of `B`, unsigned big endian |
| 17–20 | Number of original authenticated page records |
| 21–24 | Total final PDF pages, including seal sheets |
| 25–56 | SHA-256 commitment to ordered page signatures |
| 57–end | 64-byte Ed25519 signature (v1), 3,309-byte ML-DSA-65 signature (v2), 2,420-byte ML-DSA-44 signature (v3), 2,479-byte FALCON-MRM-1024 signature (v4), 1,251-byte FALCON-MRM-512 signature (v5), 64-byte ECDSA-P256 signature (v6) or 65-byte Ethereum signature (v7) |

For revisions 1–6 both domains below use the receipt revision from the table. Substitute the
single ASCII digit from `1` through `6` for `N`. For example, mode 7 uses the
receipt domain `QRed final PDF receipt v3` and the record domain
`QRed final PDF ordered page records v3`.

For those revisions the signature covers the UTF-8 domain `QRed final PDF receipt vN`, followed
by a zero byte, the full 57-byte header and the 32-byte digest of `B`.
Modes 6 and 7 use pure ML-DSA with an empty context. Modes 8 and 9 sign the
complete receipt message as M2 and require an empty recovered M1. Receipt
revision 4 belongs to mode 8 alone. Account mode 4 still uses revision 1.
Mode 10 corresponds to the single ASCII page version `A` and uses ECDSA
with SHA-256 and a canonical low-S signature. Every header field, including the signing mode, is authenticated.

Revision 7 requires mode 11 and vB pages. Use the [QRedFinalPDF typed message](COMPACT_SEALS_V3.md#ethereum-wallet-seals)
in place of the binary receipt message. Derive the key ID from the full
signed address. Include the original page count, final page count, byte
length of `B`, `SHA256(B)` and ordered commitment in the typed fields.
Check that every position has the same address, chain ID, root and document
signature. Recompute the root over the complete ordered page hashes.
A successful integrity check leaves wallet ownership unconfirmed.

For the record commitment, hash the UTF-8 domain
`QRed final PDF ordered page records vN`, a zero byte, a four-byte
big-endian count, and the ordered raw page signatures with SHA-256.
For revisions 1–6 each signature has the same fixed width as the receipt
signature. For revision 7 use `N` = `7` and the ordered 67-byte vB records
(shared signature followed by the two-byte one-based position).
Changing QR transport chunks preserves those signed records.

## Verification and trust

Inspection copies the upload before asynchronous work and returns an opaque
candidate, not a verified verdict. Verification reconstructs `B` by removing
exactly the canonical comment block and requires exact re-embedding to
reproduce the uploaded bytes. It hashes every other byte without trimming, repairing,
reserializing, accepting suffixes or searching older revisions for a signature
that happens to pass.

The verifier requires the complete independently authenticated page records
from this upload. Records must share the correct mode, key, document root,
timestamp and ordered page count. Account records also require authenticated,
matching provider identity. Their signature commitment must match the receipt.
The parsed final page count must match the signed count.

Local receipts use the key that verified the local page records. A key
from an [optional lookup](EXTERNAL_KEYS.md) can verify file integrity.
Confirm the identifier independently before attributing the file to its
claimed issuer. Account receipts use the
bundled authority key identified by the authenticated record context. A key
inside an untrusted document cannot establish its own trust. A receipt valid
under another selected key must not be described as file tampering merely
because the current trust selection is different.

The minimal receipt commits to records but does not carry them. Optical QR
recovery remains part of the PDF path. It is OCR and the human review queue
that exact-file success can bypass.

## Lifecycle and fallback

Opening a whole PDF starts a new check while retaining a manually selected
key. An externally fetched key applies only to its matching records in the
current check. Inspection, optical recovery, record authentication and receipt checking
share an upload generation and cancellation signal. No page enters the OCR
queue while that decision is pending. Successful proof publishes an explicit
file result and renders the authenticated PDF, with no fabricated OCR match.

File replacement, photo/camera replacement, key changes, cancellation, clearing,
page exit and component disposal invalidate earlier proof. A filename or QR
record ID alone cannot identify the uploaded bytes. Late asynchronous results
must be discarded after the upload/session/trust generation changes.

Changing the key during QR discovery leaves the scan running. Verification
uses the latest key when discovery finishes. For a completed scan, a key
change reuses the same upload and discovered records, clears previous
results and checks signatures and the receipt again. A failed read releases
partial captures and cannot be restarted by changing the key.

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

Service worker installation and updates cache the readers, workers, PDF
fonts, character maps and image decoders so the first PDF can open offline.
The optional readiness check verifies cached files against a bounded resource
manifest with sizes and hashes. Neither step reads a document.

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

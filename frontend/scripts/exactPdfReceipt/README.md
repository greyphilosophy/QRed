# Exact final-PDF receipt experiment

This is an isolated, local-key proof of concept. The QRed application does not
import it, no QR format has changed, and account signing is not implemented.
The broader design and its open integration decisions are documented in
`docs/EXACT_PDF_VERIFICATION.md`.

The precise claim is: the uploaded digital file contains the exact finished PDF
bytes authenticated by the supplied trusted signing key, together with one
canonical authenticated receipt. It does not claim that OCR transcribed the
source correctly or that a printed/photo copy has the same pixels.

## Run the optional experiment

From `frontend/`:

```sh
npx vitest run --config scripts/exactPdfReceipt/vitest.config.mjs
```

The command requires the repository's JavaScript dependencies, Python with
`pypdf`, and `pdftoppm` (Poppler). Its `.acceptance.mjs` filename keeps it out of
the application's default Vitest discovery. Generated public PDFs, page PNGs,
and `summary.json` are written to the ignored
`frontend/test-artifacts/exact-pdf-receipt/` directory.

The fixture contains two invented Cedar Archive pages. It creates authentic
page signatures with the existing `createQRedSeals`, independently verifies them
with `verifySealCollection`, and uses production seal-sheet rendering to produce
the finished three-page PDF. Its two-leaf document root follows the existing
text-body Merkle construction. It is not a source-OCR or browser/UI acceptance
test. The receipt helper itself only parses a bounded trailer, hashes bytes,
checks signatures and record binding, and checks the authenticated PDF page
count; it does not call OCR.

## Construction

Call `attachExactPdfReceipt(baseBytes, { privateKey, publicKey, verifiedPages })`
only after all ordinary PDF rendering has finished. `verifiedPages` must come
from independent page-signature verification, never an uploaded JSON claim or
fields taken from the receipt. This prototype supports local v3 records only.

The bounded profile accepts the pinned pdf-lib writer's exact final trailer:
`startxref`, a canonical decimal offset, and `%%EOF`, with LF separators and no
trailing bytes. It adds one ASCII comment line immediately **before** that
trailer. The existing cross-reference offset and all preceding object offsets
remain unchanged. The line is 195 bytes, including its terminating LF, and
stays below 255 columns.

The comment's 160 canonical Base64URL characters encode this fixed 120-byte
payload:

| Bytes | Field |
| --- | --- |
| 0-7 | Existing signing-key identifier |
| 8-15 | Original finished-PDF length, unsigned big endian |
| 16-19 | Number of independently authenticated source pages |
| 20-23 | Final PDF page count, including seal sheets |
| 24-55 | SHA-256 commitment to the ordered page signature IDs |
| 56-119 | Ed25519 signature |

The signature message contains a new experimental domain, the entire 56-byte
header, and the computed SHA-256 digest of **every** byte of the finished PDF
before receipt insertion. The page-record commitment has its own domain,
an explicit count, and fixed-width 64-byte signature IDs. It binds the signing
iteration as well as page order; transport/chunk changes do not redefine it.

Verification removes exactly the canonical comment, reconstructs all original
finished-PDF bytes without normalization, and requires exact re-embedding to
match the upload. It verifies with an externally supplied trusted key and
strict Ed25519 encoding, compares the independently authenticated ordered page
records, and checks the parsed final page count. No key contained in the
receipt is automatically trusted. Issuance reserves receipt bytes within the
128 MiB experimental input/output limit.

Successful verification returns an immutable `verifiedFile` Blob containing
only the authenticated reconstructed PDF. The input is copied synchronously
before the first await, so caller mutation cannot substitute a different
buffer between hashing and rendering. Failed or absent proof returns the
untouched uploaded bytes in `fallbackFile`; callers must never render a
stripped or repaired version after a failed proof.

## Results and limits

The suite checks byte equality of all three pages before and after insertion
within PDF.js and, independently, Poppler. It exercises both xref streams and
xref tables, visible text edits, reordered/added pages, same-length byte
changes, copied/moved/duplicated receipts, genuine incremental PDF updates,
forged marker text in strings/streams, trust/record substitution, malformed
fields, strict signature encoding, cancellation, and immutable render output.
The incremental test includes both pypdf's normal final LF and a revision with
the exact supported terminal suffix. Timings and actual added bytes are
recorded in `summary.json`; they describe this small fixture, not end-to-end
application performance.

`absent` means **no recognized receipt at the current terminal position**. It
does not prove a receipt never existed. Removing a receipt or appending a new
revision can reach legacy content checking, but can never produce the
`matched` exact-file verdict. A recognizable malformed or displaced candidate
in the bounded terminal comment region is `invalid`. The verifier never
searches earlier revisions for a signature that will pass. A future policy
that must detect removal permanently needs an authenticated receipt-required
signal; this prototype does not add one.

The prototype also uses `invalid` for unsupported size, header, or terminal
grammar, including an ordinary unreceipted PDF with a final newline. That
status alone does not establish that a receipt was present or that tampering
occurred; a production UI needs a more specific reason classification.

Application integration must keep exact-file proof separate from OCR/content
matches and bind it to the current upload generation. Opening another PDF,
replacing a page photograph, cancellation, clearing the session, or changing
trust must invalidate any old result even when copied QR record IDs match.
No such UI bypass is implemented here. Account finalization remains a separate
design task because the current five-minute, commitment-bound sign-in session
ends before PDF rendering.

PDF syntax references: comments are lexical whitespace, and the final trailer
lines have a prescribed order in
[PDF Association's ISO 32000-2 syntax errata](https://pdf-issues.pdfa.org/32000-2-2020/clause07.html).
The underlying complete-file coverage principle also appears in the
[digital-signature clause](https://pdf-issues.pdfa.org/32000-2-2020/clause12.html#12.8.1).
This experimental comment format is QRed-specific; it is not an Acrobat/PAdES
signature or a new interoperability standard.

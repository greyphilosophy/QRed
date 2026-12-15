# Signed page references

Before stamping, QRed renders each nonblank original page and runs the same local
English OCR engine used for photos. It keeps embedded PDF text and adds confident
lettering found outside its line boxes, including text in images and outlined
letters. Identical wording in a header and a footer has two separate positions.
A page without recovered text gets a grayscale reference or an explicit blank
marker. If the English reader cannot load, the stamp result identifies the pages
sealed using only the embedded text and visual evidence.

For each qualifying difference on a native text line, the seal carries the exact
OCR reading and the signed position of the line. For format-1 records, the verifier independently
reads the photo. When it locates the signed line and repeats that reading, it
shows the wording for review and excludes it from the discrepancy count. Repeated
numeric ambiguities appear under **Numbers to check**. A new substitution, added
text, or the same wording in another position is compared normally. Old seals
retain their original evidence. Documents, recognized text and positions stay
in the browser. Account signing sends page commitments and final-file fingerprint metadata as described in [account attestations](ACCOUNT_ATTESTATION.md).

Format 2 can also record individual observations from the same raster and OCR
settings used to check an uploaded PDF. The baseline retains disputed or unassigned word observations, not all matching OCR words. This includes eligible words in graphics even when their confidence was too low to add them to the signed text.
Each observation has its own confidence, location, and digest of the original
pixels there. A repeated machine reading can therefore be distinguished from
one that first appeared during verification. Matching text and confidence alone
cannot establish that a digit, letter, or graphic is unchanged.

Source-reading exceptions require unambiguous word-to-line assignment and valid
photo boxes with at least half of each box inside the projected signed line.
Oversized, invalid or ambiguously assigned observations use the ordinary text
comparison, including for the source-based colon and vertical-stroke exceptions.

For edge-to-edge scans with no detected page boundary, or an inner frame that
cannot locate the text, the verifier can try the full image bounds. Its aspect
must match the signed page within the stricter 2% log-ratio limit. At least three
distinctive independently read lines, spread vertically across the page, must
support one bounded scale/offset/tilt transform. Sparse, duplicated or clustered
anchors do not qualify. This fallback preserves the normal comparison of changed,
missing and added text and the source-reading location checks above. A valid
detected page boundary retains precedence.

## Budget and representation

The planner measures the compressed or plaintext size of the page text, legacy
OCR readings and the full line boxes needed to locate those readings.
Each page has its own budget. The planner reserves the signature size
before adding optional evidence. A manually placed square holds one code.
With ML-DSA-44 it can carry up to [545 encoded evidence bytes](COMPACT_SEALS_V3.md#multiple-qrs-for-one-page)
for a single page or 509 per page for a multipage PDF. Full signatures
allow 512 or 476 bytes respectively. An optional public key identifier
reduces each limit by its byte length plus one. ML-DSA-65 always needs
multiple codes. If a full signature would add a code to a page with
evidence, QRed replans once using full sizes and signs the resulting
document root. Required readings and their positions remain mandatory.
A footer or auto-positioned watermark can carry up to four. Pages using
seal sheets have a larger budget and reserve space for an eligible format-2
or compact format-3 baseline. If the document includes an appendix, its
[QRED5 bundle](DOCUMENT_BUNDLES_V5.md) carries every original page's signed
record, including pages with codes of their own.

On text pages without recorded misreadings, spare capacity can carry full line
boxes (8 bytes per nonblank line), finer line starts (2 bytes), or 16×16
line-start cells (1 byte). The planner then tries grayscale grids of up to
4,096 tiles. A thumbnail on a text page uses the capacity already allocated to
the required record. Each QR uses the smallest fitting version, up to version 40.

Account sign-in returns the identity after the page commitments are bound. When
different identity sizes could change the QR count, the planner omits optional
details and retains the complete required record. The final signing step applies
the chosen layout's limit using the actual encoded identity.

A visual reference uses a fixed dictionary of 256 four-by-four grayscale tiles:
16 flat shades and 240 oriented edges. Each tile index takes one byte before
compression. Codebook 1 is defined deterministically in `frontend/src/pageEvidence.js`
and pinned by a hash test. It is included in the app, never the seal, and must
never change under the same ID. This is ordinary nearest-vector quantization,
without a learned model or invented generative detail. Page rasterization and
area averaging occur locally; pages are processed sequentially to bound memory.

The current blank detector requires no extracted text and every pixel of the
bounded reference render to be white. This is a recorded rendering observation,
not proof that no subpixel, transparent, or otherwise invisible PDF object exists.

## Binary body format 1

Envelope flag bit 4 identifies page evidence in QRS3, QRS4, QRS6 and QRS7. It is included
in the signed metadata and account commitment, and requires the PDF flag. The
signature and Merkle leaf cover the complete **uncompressed** binary body. Existing
text-only seals remain readable. Old clients reject the new flag; update every
verifier route and saved offline copy together.

| Field | Bytes | Encoding |
| --- | ---: | --- |
| Body format | 1 | `1` |
| Body flags | 1 | Bit 0 blank, bit 1 visual, bits 2–3 line-position mode, bit 4 source OCR readings. Other bits are rejected. |
| Visible width, height | 4 | Two big-endian unsigned 16-bit integers, rounded page points |
| Text byte length | 1–4 | Canonical unsigned base-128 varint, low group first |
| Text | Variable | Strict UTF-8, including canonical line breaks |
| Line count, if mode > 0 | 1–3 | Varint; must equal the number of nonblank text lines |
| Positions | 1, 2, or 8 per line | Mode 1: high nibble X, low nibble Y, each floor(16×normalized position). Mode 2: X,Y bytes normalized by 255. Mode 3: X,Y,width,height as u16 normalized by 65,535 |
| Visual header, if present | 3 | Codebook ID 1, tile columns, tile rows |
| Visual indices | columns × rows | One dictionary index per tile, row-major; maximum 4,096 |
| Source OCR count, if flagged | Varint | One entry per recorded line, up to the layout line count, requires mode 3 |
| Each source reading | Variable | Varint count of skipped lines since the previous entry (initially line −1), then varint UTF-8 byte length and the exact observed line (1–1,024 bytes) |

The body flag for source readings is part of the authenticated payload. Verifiers
from before this extension reject a body carrying it. Refresh both verifier
routes and any offline copy to read new seals.

Coordinates have a top-left origin in the original visible, rotated page, before
footer scaling. Mode 1 identifies a cell, mode 2 a point, and mode 3 an approximate
PDF text-line box. Blank records contain no text, positions, or visual data and
cost seven body bytes. Nonblank records with empty text require a visual reference.
Trailing bytes, unknown IDs, inconsistent counts, and oversized data are rejected.
The uncompressed body shares the existing 8 MiB bound.

## Binary body format 2: original OCR observations

A record containing an OCR baseline uses body version `2` and sets bit 5 of
the body flags. Both are required. The preceding fields, including any
format-1 line readings, retain their original layout. A version-2 body must be
nonblank and use mode 3. A page without a baseline still uses version 1, with
identical bytes to older seals. Older readers reject version 2.

The baseline is the final section. Its integers use the same low-group-first
canonical varint encoding, limited here to three bytes. In order:

| Field | Encoding |
| --- | --- |
| Profile | One byte, currently `1`: QRed's first English LSTM reading of the unfiltered PDF raster, using the verification sampler (up to 2×, 4,096 pixels per edge and 6 megapixels before rounding). |
| Raster dimensions | Width and height, each a varint in pixels. |
| Word count | Varint, 1–256. Observations retain their order. |
| Word location | Five varints per word: canonical line number plus one (zero for a word outside signed lines), left, top, width, height. Boxes are positive, entirely inside the raster, and have integer, half-open edges. |
| Confidence and wording | Confidence byte, 0–100, followed by the UTF-8 byte length as a varint and the NFC word. A word is 1–1,024 bytes, with no whitespace or control characters. Confidence is the recognizer's score, not a probability that the document matches. |
| Original crop digest | Exactly 32 bytes of SHA-256 of the opaque original RGBA pixels in the witness rectangle described below, row-major, with no padding or resampling. The digest, wording, confidence and location are covered by the page signature. |

The complete section is limited to 16 KiB and the sum of its crop areas to
two million pixels. An exact word box may occur only once; identical text at
different locations remains distinct. The baseline is sparse: it records
disputed and unlisted observations, not a transcript of every word. An omitted
baseline makes no claim about what the reader saw or did not see. The planner
retains the whole block when sizing the signed record. Optional thumbnail
detail cannot displace it. Compact watermark layouts require the block to fit
the existing QR allocation and preserve a readable fallback footer. That
budget uses the actual page dimensions, caption, first-page navigation code,
and the minimum printed QR module size of 0.9 points. If the baseline
exceeds the applicable budget, the planner omits the whole block and recomputes
the original record, preserving its canonical text and legacy line readings.
Account signing reserves room for the account identity before making this
decision.

For an observation outside the signed rows, the witness is the exact original
word box. For a word assigned to a row, the witness encloses both the word and
that complete signed line box so a missing neighbor cannot be excused by the
unchanged pixels of one word. Convert the stored mode-3 coordinates to raster
pixels, round the left/top edges down and the right/bottom edges up, and clip
to the frame. Each distinct witness is hashed once within the same two-million-
pixel work limit. The seal contains no original crop pixels.


## Binary body format 3: compact OCR observations

A compact baseline retains every logical field from format 2: the original
recognition profile, raster dimensions, each disputed word, its confidence and
pixel location, and its complete 32-byte signed image witness. It does not
discard different OCR outcomes or weaken the pixel-match acceptance rule.

The body header and flags are the same as format 2, except that the body version
is `3`. The final baseline section encodes, in order:

1. The same profile byte and canonical width, height, and observation count.
2. A varint witness count (1–256) followed by the distinct 32-byte SHA-256
   witnesses in order of first appearance.
3. For each observation: a varint line/location code, two location varints,
   width and height varints, confidence byte, length-prefixed NFC UTF-8 word,
   and a varint index into that witness table.

The line/location code equals twice the format-2 line reference plus a low
bit. A clear low bit stores absolute `x0,y0`; a set bit stores signed
zigzag deltas from the previous observation's `x0,y0` (initially `0,0`).
The encoder uses deltas only when the two location varints are strictly
shorter than absolute coordinates; ties use absolute coordinates. Width and
height are unchanged. This saves location bytes without rounding or changing
the matching rectangles. A canonical decoder rejects alternate dictionary
orders, unused entries, nonminimal varints, and nonminimal location modes.

The same 16 KiB baseline, 256-observation, and 2-million-pixel source-work
limits remain in force. The decoder reconstructs the exact format-2 logical
observations; signatures still authenticate every word, confidence, position,
and original image hash. Older format-1 and format-2 seals remain readable.

The planner compares *compressed* full page bodies, not merely uncompressed
baseline sizes. It emits version 3 only if its actual chosen encoding is
smaller than version 2; ties retain version 2. It then applies the existing
QR capacity and readable-footer constraints. If the optional baseline cannot
fit, the original v1 layout and its required line readings remain available.
Legacy line readings are not deleted automatically: they originate from a
different source OCR pass and can supply evidence when an optional baseline
is omitted.

## Placement and verification

The page editor controls the printed carrier. Each page still contributes
one record to the document root, including when the issuer places a code on
only one part of the page. Choosing a different layout can change the space
available for optional evidence. Resolve overrides before planning evidence,
then compute the root and sign the complete ordered set. A manual square must
hold one complete record. A placement error leaves the document unfinished.

**Watermarks** is the default layout. Readable watermark
pieces stay on each original text page. If any piece needs an appendix (including
image-only and blank pages), appended sheets carry a jointly compressed bundle
of all signed page records. See [document bundles](DOCUMENT_BUNDLES_V5.md).
**Watermarks with footer fallback** uses a per-page footer when needed.
Explicit footer modes skip watermark placement.
Text pages with embedded logos or pictures can use watermarks if the rendered
seals are recoverable. The original visible crop is rendered once for placement
analysis. A bounded obstruction map distinguishes broad dark regions and gray
interference from thin black strokes and their antialiased edges. Integral maps
score the data area, finder/format regions, timing strips, lower-right alignment
pattern, and quiet zone at possible positions and sizes. The score also favors
larger modules. These weights rank placements; they are not probabilities of
successful scanning or allowances for cryptographic errors.

The optimizer evaluates that map on a bounded spatial grid and refines the best
location. It does not draw, render, or scan each candidate. Multiple seals use
aligned rows/columns and a shared size, with the worst part weighted most. Page
margins, legacy square navigation-code keepouts, and the 1.5-point minimum module
size remain hard constraints. Full-page rectangles can instead accept an optional
navigation overlay after both the link and signed watermark pass clean and
simulated-print decoding; the overlay never covers original page ink.
The optimizer does not enumerate arbitrary packings or QR rotations and
cannot promise to find every usable placement. Only the chosen layout is drawn
and checked for exact payload recovery. Its geometry is retained if other pages
need to be rebuilt with footers; fallback never starts another placement search.

In **Watermarks with footer fallback**, image-only/blank pages use a clear footer. A
failed watermark placement or rendered scan falls back on that page too. The PDF
is rebuilt from the original, so failed watermark ink is not retained. Letter pages
expand to legal size; other pages shrink to leave room. Crops and rotations are
preserved visually. This automatic fallback retains the same signed records.
User edits after failure start a new signing attempt. No QR-placement geometry or automatic photo alignment is encoded
in this format.

An intact seal moved to another blank area on the original page can still
authenticate the page evidence. The [final-file receipt](FINAL_PDF_RECEIPTS.md)
detects changes to the issued PDF bytes. Stored positions describe original
page content. A rendered-PDF regression test moves the stamped code to two
different blank areas on text, image-only, and blank pages, checks that no content
pixels changed, and rescans the whole page to recover the same signed reference.
This does not detect covered content: a valid signature alone cannot establish
that the seal, or any other obstruction, leaves every part of the page visible.

After signature validation, both verifier screens show the decoded reference
beside a captured or uploaded photo. A line selector highlights recorded locations.
Unverified/invalid records never appear as authenticated visual references. This
view works offline without loading OCR. Image comparison is **manual**, with no
confidence percentage or automatic image-match verdict. Exact text comparison
remains available separately when the seal contains text.

Signing a compressed image authenticates the stored approximation. It does not
prove the printed image is identical: small marks, colors, digits, faces, and
other important details can disappear, and distinct originals can produce the
same reference. These thumbnails are useful visual context, not reliable ID-photo
substitution detection. Print/camera reliability still needs physical testing.

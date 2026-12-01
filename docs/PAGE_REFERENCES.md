# Signed page references

Before stamping, QRed renders each nonblank original page and runs the same local
English OCR engine used for photos. It keeps embedded PDF text and adds confident
lettering found outside its line boxes, including text in images and outlined
letters. Identical wording in a header and a footer has two separate positions.
A page without recovered text gets a grayscale reference or an explicit blank
marker. If the English reader cannot load, the stamp result identifies the pages
sealed using only the embedded text and visual evidence.

For each qualifying difference on a native text line, the seal carries the exact
OCR reading and the signed position of the line. The verifier independently
reads the photo. When it locates the signed line and repeats that reading, it
shows the wording for review and excludes it from the discrepancy count. Repeated
numeric ambiguities appear under **Numbers to check**. A new substitution, added
text, or the same wording in another position is compared normally. Old seals
retain their original evidence. Documents, recognized text and positions stay
in the browser. Account signing receives only the existing page commitments.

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

The planner measures the compressed or plaintext size of the page text, all
recorded OCR readings and the full line boxes needed to locate those readings.
These bytes determine how many QR codes the page needs. The default layout can
put up to four codes on the original and append any remaining pieces on seal
sheets. An original-page-only layout reports an error if the complete record
exceeds its four-code limit. The signer can choose a layout with seal sheets.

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

Envelope flag bit 4 identifies page evidence in both QRS3 and QRS4. It is included
in the signed metadata and Google commitment, and requires the PDF flag. The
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

## Placement and verification

**Watermark with appended overflow** is the default layout. Readable watermark
pieces stay on each original text page. If any piece needs an appendix (including
image-only and blank pages), appended sheets carry a jointly compressed bundle
of all signed page records. See [document bundles](DOCUMENT_BUNDLES_V5.md). **Automatic** and
**Pale watermark (experimental)** use a per-page footer fallback. Explicit
footer modes skip watermark placement.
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

Image-only/blank pages use a clear footer in Automatic and watermark modes. A
failed watermark placement or rendered scan falls back on that page too. The PDF
is rebuilt from the original, so failed watermark ink is not retained. Letter pages
expand to legal size; other pages shrink to leave room. Crops and rotations are
preserved visually. Fallback changes placement only, so it does not need another
Google receipt. No QR-placement geometry or automatic photo alignment is encoded
in this format.

An intact seal can be moved into a blank area on the original page without
re-signing. Stored positions describe the original page content, not the QR's
printed location. A rendered-PDF regression test moves the stamped code to two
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

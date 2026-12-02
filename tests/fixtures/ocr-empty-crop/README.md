# Empty line-crop recovery regression

These are entirely fictional training records from the local QRed issue #266
OCR evaluation of 2026-12-02. They contain no personal records, authentic QR
payload, or valid cryptographic seal. The pale grid is a deterministic pseudo-QR
background. The test exercises recognition and comparison, not seal validity.

The PNGs are byte-for-byte copies of these cases from that evaluation's
`corpus.mjs` generator (`frontend/scripts/benchmarkSecondOcr/corpus.mjs` in the
associated benchmark patch):

| File | Corpus case | SHA-256 |
| --- | --- | --- |
| `unchanged.png` | `letter--unchanged--phone-lowres` | `0094889259de9298ff20b9398cb27a4de47bb31d2565eb22803dfb870e432130` |
| `status-altered.png` | `letter--status-altered--phone-lowres` | `46c3b643dedf3159355c1d85c65540eaf44cd435e4373364297f802d00d7ea0e` |
| `year-7-to-2.png` | `letter--year-7-to-2--phone-lowres` | `ad475fce12180b44af2415d33f3dafcb92e2ff40d66abdcbbddae4321b3629a0` |

Each source page was rendered at 1200 × 1553 pixels in DejaVu Sans, printed with
a global scale of 0.94 and offsets of 0.03/0.025 page widths/heights, downsampled
to 45%, encoded at JPEG quality 60, and restored to the original dimensions.
This is a simulated resolution/compression stress case, not a phone capture.
`reference.json` retains the reference text and original glyph geometry, exact
font hash, render transform, image hashes and independently known visible text.
Tests decode the existing PNGs; they do not need the source font installed.

The status alteration changes `Complete` to `Incomplete`; the numeric
alteration changes `2037` to `2032`. A fourth test deliberately erases the banner
from a copy of `unchanged.png` while retaining the same reference, checking that
an empty crop does not synthesize the expected lettering.

The regression uses the same pinned LSTM English package as the application,
fresh workers for each case, production crop planning/selection/comparison, and
a canvas transport adapter. Its preparation bridge copies the source pixels
without QR searching, desk detection, watermark cleanup or reference-guided
pixel edits. Reference text/geometry is used only by production scheduling and
comparison. Recognition receives pixel bytes, `{}` options and the ordinary
segmentation/threshold parameters; signed wording, word lists, character hints
and whitelists never enter the recognizer. Source pixels are hashed before and
after reading, and the known empty stronger-threshold crop is matched to the
successful gentler reread by its exact pixel hash.

Run from `frontend`:

```sh
npm test -- src/verifier/photoOcr.emptyCrop.test.js
```

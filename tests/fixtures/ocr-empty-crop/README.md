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
after reading, and any successful gentler reread is matched to its original empty crop by exact pixel hash. Immediate strong-threshold recognition is also accepted when independently correct. A separate mandatory real-engine regression pins the original difficult crop.

Run from `frontend`:

```sh
npm test -- src/verifier/photoOcr.emptyCrop.test.js
```

## Native canvas upgrade (PDF.js security maintenance)

[CI comparison 47611170924](https://github.com/greyphilosophy/QRed/actions/runs/47611170924)
ran the unchanged suite on the original canvas 1.0.2 and upgraded canvas 1.2.1.
Original canvas produced a 482×64 banner crop with empty strong-threshold
recognition, then read "Orientation Complete" at the gentler setting.
Upgraded canvas produced different resampling pixels and recognized the banner
on the strong-threshold pass. Both preserve the unchanged, altered-year,
altered-status and erased-banner outcome assertions.

`unchanged-empty-crop.png` is the actual original production crop emitted as PNG
in that CI run, not a newly drawn imitation. SHA-256:
`4b5f489c1b84b6cb5a1d767c5c55cb38ecfa378263d33045409d4648d2c86b07`. Its original RGBA pixel digest is in
`reference.json`. The mandatory real-engine test reads these exact PNG bytes
twice with the two ordinary segmentation/threshold parameter sets and requires
empty then correct output. The existing controlled-worker tests still prove
that production retries identical pixels, restores parameters, respects
budgets and cancellation, and preserves conflicting readings. No production
OCR thresholds, source pixels, or altered-document expectations are changed.

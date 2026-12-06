# Fictional stronger-ECC watermark fixture

`QRed_Stronger_ECC_Test.pdf` is an **unsealed** US Letter workshop notice with
two 48-point black panels. All names, identifiers and events are fictional.

Each panel starts 42 points from the left and is 528 points wide. Their centers
are 260 and 530 points from the top. They are drawn before the source text; text
inside each panel uses white ink so no original words are hidden. Every word,
font and size matches `../black-banner/QRed_Black_Bar_Test.pdf`.

The workshop row moves down six points, the coordinator paragraph down four,
and the final reference paragraph down fourteen to keep every glyph wholly
inside or outside a panel. Other text positions are unchanged. The generator
checks these constraints, exact extracted text, and correct black/white text
color. A fresh signed reference in `expected.json` includes this exact page's
text, line positions and visual reference. The old black-banner seal is not
reused, because its signed visual evidence describes the older page.

Regenerate from the repository root:

```sh
python tests/fixtures/watermark-ecc/generate.py
```

The generator reuses the original fixture's fonts and paragraph/text helpers.
It requires ReportLab, PyMuPDF and the same Liberation Sans fonts used by the
original generator. It prints both the PDF and extracted-text SHA-256 digests.

From `frontend/`, regenerate the signed reference with the actual source OCR,
evidence planning and signing functions:

```sh
node node_modules/vite-node/vite-node.mjs scripts/prepareWatermarkEccFixture.mjs
```

The script uses a fixed timestamp and the openly published test key. It records
source, raster, evidence and payload hashes, and explicitly records whether OCR
was available. The checked-in reference used real source OCR with no fallback.
It contains one 2,008-byte zlib payload, automatically encoded as version 33-L.
The corresponding stronger candidate is version 38-M. Both use the same
signed bytes and physical watermark rectangle.

Run the optical regression from `frontend/`:

```sh
npm test -- src/qr/watermarkEcc.regression.test.js --maxWorkers=1 --minWorkers=1
```

Set `QRED_ECC_OUTPUT_DIR=../tests/fixtures/watermark-ecc/results` to regenerate
the compared PDFs and measured JSON. `results/` includes the current policy's
appended-sheet output, its failed full-page L attempt, and the explicit M
candidate. This experiment does not add an automatic ECC retry to production.

See [the experiment report](../../../docs/experiments/stronger-watermark-ecc.md)
for the controlled comparison and its limits. The source PDF and all names,
records, keys and outputs in this directory are synthetic test material.

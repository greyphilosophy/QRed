# Stronger error correction for a denser pale watermark

## Finding

A synthetic two-panel page makes the current sealer abandon its pale
watermark and append one seal sheet. Encoding the **same signed payload** with
M correction instead of the automatically selected L correction produces a
denser, full-page watermark that passes the existing clean and simulated-print
preflight at the original 10% ink strength.

This is a controlled experiment establishing a useful candidate for an
automatic ECC retry. It does **not** add that retry to production sealing.
The encoder, decoder, preflight and fallback policy are unchanged from the
merged baseline `c89b1d1a014361860f7e54097f8cf0c03f8bda7e`.

## Fixture

The unsealed source is
[`QRed_Stronger_ECC_Test.pdf`](../../tests/fixtures/watermark-ecc/QRed_Stronger_ECC_Test.pdf).
It is a fictional US Letter equipment-orientation notice, derived from the
existing black-banner fixture. It contains two opaque black panels, each
528 x 48 points, starting 42 points from the left and centered 260 and 530
points from the top. Text inside each panel is white.

Every source word remains visible and matches the freshly signed test record.
Three small vertical text adjustments keep glyphs clear of panel boundaries;
the generator checks text identity, fonts, sizes, ink colors and boundaries.
The panels are drawn before the text, rather than painting over signed words.

The source PDF SHA-256 is
`85e41566e724ce12aa365b5cd315fb5319a16bb713e7467c1b1714780e07f274`.

## Controlled comparison

Both encodings use the single, fixed 2,008-byte zlib payload in
`tests/fixtures/watermark-ecc/expected.json`. The physical watermark rectangle
is unchanged: x = 54, y = 54, width = 504, height = 684 points. The source
page, signed text, signature, timestamp and watermark gray are held constant.

| Property | Current automatic symbol | Stronger candidate |
|---|---|---|
| QR version | 33 | 38 |
| Error correction | L | M |
| Grid | 149 x 149 modules | 169 x 169 modules |
| Module width | 3.38 pt | 2.98 pt |
| Pale ink | 10% black | 10% black |
| Clean full-page preflight | Fails | Passes |
| Simulated-print full-page preflight | Fails | Passes |

The larger grid has about 28.6% more modules in the same page area. Both
module widths remain above the existing 1.5-point watermark minimum.

The record is generated from this exact source through the production source
OCR, page-evidence planner and signing functions. OCR was available with no
mock or fallback. The 5,693-byte evidence includes the current page's visual
reference and line positions, rather than reusing an older page's thumbnail.
Running reference generation twice produced byte-identical signed output.

The baseline also runs through `renderSealedPdf()` with `watermark-sheets`.
That invokes its actual darker-ink, alternative-placement and navigation
handling, rather than assuming an initial full-page miss means total failure.
It ends with no on-page watermark and one appended seal sheet.

The experimental candidate is drawn using the existing production
`createQRedQrSymbol()` and `drawQrSymbol()` functions with an explicit M level,
then checked by the unchanged `checkWatermarks()` implementation. No scanner
is mocked and no expected payload or signer key is supplied to the optical
decoder.

The candidate also passes the actual `decodePhoto()` entry point for both
clean and softened page images framed against a dark background. That reader
receives only pixels and dimensions. Both results recover the exact signed
payload, verify with the test public key, reject an unrelated key, and leave
the input pixels unchanged. The source PDF is unchanged as well.

The regression additionally recomputes the visual reference from a fresh
source-page render and compares it with the authenticated reference in the
seal. It checks the signed evidence-body hash and source PDF hash. This keeps
the optical test tied to the page that was actually signed.

## Compared PDFs and evidence

- [Unsealed source](../../tests/fixtures/watermark-ecc/QRed_Stronger_ECC_Test.pdf)
- [Current sealing policy: original page plus seal sheet](../../tests/fixtures/watermark-ecc/results/QRed_ECC_Current_Fallback.pdf)
- [Current L full-page attempt, which fails preflight](../../tests/fixtures/watermark-ecc/results/QRed_ECC_Auto_L_Failed.pdf)
- [Stronger M full-page candidate, which passes](../../tests/fixtures/watermark-ecc/results/QRed_ECC_M_Passed.pdf)
- [Measured results](../../tests/fixtures/watermark-ecc/results/results.json)
- [Synthetic fixture public key](../../tests/fixtures/watermark-ecc/demo-public-key.txt)

The public test key establishes the experiment's signature checks, not a real
issuer's identity. The experiment is implemented in
[`watermarkEcc.experiment.test.js`](../../frontend/src/qr/watermarkEcc.experiment.test.js).

## Reproduce

From the repository root, regenerate the unsealed source if needed:

```sh
python tests/fixtures/watermark-ecc/generate.py
```

From `frontend/`, regenerate its fixed signed reference if needed, then run the
optical experiment:

```sh
node node_modules/vite-node/vite-node.mjs scripts/prepareWatermarkEccFixture.mjs
npm test -- src/qr/watermarkEcc.experiment.test.js --maxWorkers=1 --minWorkers=1
```

Set `QRED_ECC_OUTPUT_DIR` to also export the compared PDFs and measured JSON
report. The directory is optional; normal test runs do not write artifacts.

```sh
QRED_ECC_OUTPUT_DIR=../tests/fixtures/watermark-ecc/results npm test -- src/qr/watermarkEcc.experiment.test.js --maxWorkers=1 --minWorkers=1
```

## Interpretation and next implementation gate

The current sealer has not exhausted the page's useful watermark capacity
when it falls back on this fixture. A denser, stronger-ECC representation can
recover the exact same signed record while keeping the original pale ink.

Once automatic ECC retries are implemented, this fixture's production-sealer
expectation should change from an appended sheet to a verified full-page
watermark. The explicit weak-ECC negative controls should remain. The retry
must plan and stamp the same upgraded symbol, enforce the existing physical
module-size minimum, retain all signed bytes, and pass the same preflight.

This is one deterministic optical fixture, not a physical printer/phone
acceptance result. A newly signed UI document can have a different payload,
signature, identity, OCR evidence, compression choice or QR mask; merely
uploading the source with another signer is not guaranteed to reproduce this
exact baseline failure. The fixed record makes the comparison reproducible.
Changing QR version and ECC also changes codeword placement and the selected
mask (6 for L, 3 for M here); the observation establishes that this stronger
candidate succeeds, rather than isolating the contribution of parity alone.
The experiment addresses seal recovery, not OCR comparison of photographed
text. It does not change the existing fallback policy or relax verification.

# Stronger error correction for a denser pale watermark

## Finding

A synthetic two-panel page makes the original low-correction watermark fail
its readability checks. Encoding the **same signed payload** with
M correction instead of the automatically selected L correction produces a
denser, full-page watermark that passes the existing clean and simulated-print
preflight at the original 10% ink strength.

This is now a regression for the automatic ECC retry. After both existing
full-page ink strengths fail, production tries the strongest higher correction
level that can carry the same symbols, followed when appropriate by four
balanced H-level symbols. Every candidate keeps the signed envelope intact,
must meet the existing module-size minimum, and must pass the unchanged
clean/softened full-page preflight before replacing the printed transport.
The original negative controls and historical results from baseline
`c89b1d1a014361860f7e54097f8cf0c03f8bda7e` remain below.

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

| Property | Original automatic symbol | Stronger candidate |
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

The regression also runs through `renderSealedPdf()` with `watermark-sheets`.
That invokes the actual ink-strength, representation and navigation handling.
It must now finish with the M-level full-page watermark, no appended sheet,
and the exact original signed payload. The checked-in fallback PDF records
the older behavior for comparison.

The experimental candidate is drawn using the existing production
`createQRedQrSymbol()` and `drawQrSymbol()` functions with an explicit M level,
then checked by the unchanged `checkWatermarks()` implementation. No scanner
is mocked and no expected payload or signer key is supplied to the optical
decoder.

The candidate also passes the production `decodePhotoWithRecovery()` entry point for both
clean and softened page images framed against a dark background. That reader
receives pixels, dimensions and the configured test public key; the optical
decoder receives no expected payload or document wording. Both results recover the exact signed
payload, verify with the test public key, reject an unrelated key, and leave
the input pixels unchanged. The source PDF is unchanged as well.

The regression additionally recomputes the visual reference from a fresh
source-page render and compares it with the authenticated reference in the
seal. It checks the signed evidence-body hash and source PDF hash. This keeps
the optical test tied to the page that was actually signed.

## Compared PDFs and evidence

- [Unsealed source](../../tests/fixtures/watermark-ecc/QRed_Stronger_ECC_Test.pdf)
- [Historical fallback: original page plus seal sheet](../../tests/fixtures/watermark-ecc/results/QRed_ECC_Current_Fallback.pdf)
- [Original L full-page attempt, which fails preflight](../../tests/fixtures/watermark-ecc/results/QRed_ECC_Auto_L_Failed.pdf)
- [Stronger M full-page candidate, which passes](../../tests/fixtures/watermark-ecc/results/QRed_ECC_M_Passed.pdf)
- [Historical measured results](../../tests/fixtures/watermark-ecc/results/results.json)
- [Synthetic fixture public key](../../tests/fixtures/watermark-ecc/demo-public-key.txt)

The public test key establishes the experiment's signature checks, not a real
issuer's identity. The experiment is implemented in
[`watermarkEcc.regression.test.js`](../../frontend/src/qr/watermarkEcc.regression.test.js).

## Reproduce

For the current checkout, run `make benchmark BENCHMARK=stronger-watermark-ecc` from the repository root.
The mandatory regression suite runs without report generation by default; the
benchmark command enables measurement, uses one worker, and keeps artifacts in
a fresh ignored directory. Historical revisions used the filename
`watermarkEcc.experiment.test.js`; keep the historical harness for historical comparisons rather
than assuming this renamed current suite existed at that revision.


From the repository root, regenerate the unsealed source if needed:

```sh
python tests/fixtures/watermark-ecc/generate.py
```

From `frontend/`, regenerate its fixed signed reference if needed, then run the
optical experiment:

```sh
node node_modules/vite-node/vite-node.mjs scripts/prepareWatermarkEccFixture.mjs
npm test -- src/qr/watermarkEcc.regression.test.js --maxWorkers=1 --minWorkers=1
```

Set `QRED_ECC_OUTPUT_DIR` to also export the compared PDFs and measured JSON
report. The directory is optional; normal test runs do not write artifacts.

```sh
QRED_ECC_OUTPUT_DIR=../tests/fixtures/watermark-ecc/results npm test -- src/qr/watermarkEcc.regression.test.js --maxWorkers=1 --minWorkers=1
```

## Automatic retries and acceptance

The original sealer had not exhausted the page's useful watermark capacity
when it fell back on this fixture. A denser, stronger-ECC representation can
recover the exact same signed record while keeping the original pale ink.

The production-sealer expectation is now a verified full-page watermark.
The explicit weak-ECC negative controls remain. The selected correction level
travels with the planned layout so planning, stamping and navigation retries
use the same representation. Failed candidates leave the original transport
available for the established compact/footer/sheet fallback. Successful
one-to-four changes also update the returned seal counts and transport IDs.

The separate fictional dense-letter fixture in
`tests/fixtures/adaptive-watermark/` covers a record that fits a single L QR
but cannot fit any single M QR. It must gain optical resilience by splitting
the same signed envelope into four H symbols, even though single-QR capacity
was not exceeded. Both fixtures test the real photo workflow as well as the
sealer's known-page checks; physical printer/phone acceptance remains separate.

### Recovery of conflicting multipart readings

Finding all chunk indexes is only an apparent complete result. A parity
recovery can produce a structurally valid chunk whose bytes fail the assembled
record digest. The photo worker now retains those alternative readings and
checks complete combinations through the normal digest, envelope, body and
signature verifier. It prefers changing one reading at a time so a new reading
can repair a damaged piece without replacing the other correctly read pieces.

The search allows at most 32 distinct verification attempts, 16 parts per
candidate and 64 KiB of candidate text. It shares the original scan deadline
and prepared image, and allows at most two additional final aligned passes.
Repeated readings are deduplicated. A previously examined result no longer
prevents another existing erasure method from reading the same grid.

Only an intact assembled record can resolve conflicting alternatives. A
signature failure prompts further recovery only when the configured key or
trusted authority matches the record; missing and unrelated keys retain their
normal UNVERIFIED/INVALID outcomes. Unresolved complete readings remain
available for a clear verification failure. They never become an unchecked
successful watchdog checkpoint, and unrelated records remain in the result.
No expected wording or signed source bytes are supplied to optical recovery.

When exporting new results, this test writes
`QRed_ECC_Automatic_M_Passed.pdf` for the production output. The older
`QRed_ECC_Current_Fallback.pdf` and checked-in results JSON are historical
evidence, not the current acceptance expectations.

This is one deterministic optical fixture, not a physical printer/phone
acceptance result. A newly signed UI document can have a different payload,
signature, identity, OCR evidence, compression choice or QR mask; merely
uploading the source with another signer is not guaranteed to reproduce this
exact baseline failure. The fixed record makes the comparison reproducible.
Changing QR version and ECC also changes codeword placement and the selected
mask (6 for L, 3 for M here); the observation establishes that this stronger
candidate succeeds, rather than isolating the contribution of parity alone.
The experiment addresses seal recovery, not OCR comparison of photographed
text. Automatic retries retain the final fallback layouts and the existing
verification requirements.

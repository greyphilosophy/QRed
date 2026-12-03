# Optical splitting for a dense pale watermark

This entirely fictional workshop notice exercises a distinction between QR
capacity and readability: its complete signed record fits one QR, but the
original printed ink makes that representation fail watermark preflight.
Four smaller symbols with stronger error correction recover the same record.

All wording and vector artwork come from `generate.py`. No user-uploaded PDF,
real organization logo, personal information, or source-document seal is
included. The public demonstration key establishes test signatures only.

## Frozen case

`QRed_Dense_Workshop_Notice.pdf` is a one-page Letter notice with a narrow opaque
status bar, a fictional geometric mark, and dense lower paragraphs. Its source
SHA-256 is `68e46b63792bf5b328a10361fedbd80bde1f593410c37aba8d8c4d51d24c6d30`.

The fixed reference was created through production source OCR, evidence
planning, and signing at revision `d2c0eb822d7101fe142c14f8d68420d2e82b3d2f`.
OCR was available, without mocks or signed-text hints. Its complete compressed
signed envelope is 2,584 bytes and automatically selects version 38-L. It is
larger than the maximum 2,331-byte payload for a single M-level QR.

| Representation | Clean/softened sealer preflight | Clean/softened framed-photo workflow |
|---|---|---|
| One v38-L at 10% black | Fails | Not required after preflight failure |
| One v38-L at 13% black | Fails | Not required after preflight failure |
| Four v25-Q at 10% black | Passes | Passes |
| Four v29-H at 10% black | Passes | Passes |

The old production retry policy appended one seal sheet. The adaptive policy
must keep the pale watermark on the original page, using four H-level sections
while preserving the original signed envelope, evidence and signature. H is the
bounded production fallback; Q is documented here as a controlled observation,
not a guarantee for every page or photo.

The optical acceptance test runs the real planner, renderer, preflight, photo
recovery, and collection verifier. It checks that both clean and softened page
images, framed against a dark background, recover exactly the four expected
parts and one valid record. The optical reader receives original pixels and
the public test key, never expected source text or expected payload bytes.

These are deterministic digital tests. Physical printer/phone acceptance is
still separate. A newly signed UI record can differ through identity,
timestamp, OCR readings, compression, or QR mask.

## Reproduce

From the repository root, regenerate the source with ReportLab:

```sh
python tests/fixtures/adaptive-watermark/generate.py
```

From `frontend/`, optionally regenerate the reference through the existing
source-evidence harness, then run the optical regression:

```sh
QRED_ECC_SOURCE=../tests/fixtures/adaptive-watermark/QRed_Dense_Workshop_Notice.pdf \
QRED_ECC_EXPECTED=../tests/fixtures/adaptive-watermark/expected.json \
node node_modules/vite-node/vite-node.mjs scripts/prepareWatermarkEccFixture.mjs

npm test -- src/qr/adaptiveWatermark.acceptance.test.js --maxWorkers=1 --minWorkers=1
```

Use the checked-in frozen reference for exact comparisons. A different OCR,
font, or rasterizer environment can change a regenerated reference. The test
also reconstructs the visual evidence from the exact source PDF so unrelated
or stale evidence cannot silently stand in for this page.

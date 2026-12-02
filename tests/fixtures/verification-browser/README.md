# Fictional verification-browser fixtures

This is the small, self-contained input set for
`frontend/scripts/verificationImprovements/browserSmoke.mjs`. It requires no
external experiment archive and contains no private document or signing key.

| Input | Purpose |
|---|---|
| `core--letter--standard--w010--a013--clean.png` | Fictional Fable Harbor/Rowan Example page with a 10% black watermark and a 13% black added line. Exercises bounded residual-ink regions and the actual review UI. |
| `density--letter--visual--w010--a000--print-jpeg.png` | Fictional dense visual-reference seal with synthetic print/JPEG degradation. Exercises actual QR recovery and independent signature authentication. |
| `ocr/raw/*__primary-fix-pipeline.json` | Saved independent primary-LSTM output for the first page; words, confidence and boxes are unchanged. The browser smoke makes no new OCR calls. |

Both PNGs and the saved OCR JSON are byte-for-byte copies from the frozen
December 2, 2026 experiment. The smaller manifests select only IDs, sizes,
hashes, public keys and signed seals. `provenance.json` retains the original
manifest SHA-256 values and the exact byte length/SHA-256 of every packaged input.
The driver checks those hashes before starting a browser and checks browser-decoded
RGBA hashes against the original fixture values.

The ink worker receives original pixels, observed bounding boxes and confidence;
it receives no wording, expected addition location, or signed layout. The QR
worker receives pixels and an independently supplied public key. Expected payload
hashes enter scoring only after the decoder returns. Signed content enters the
later authenticated comparison and review UI, preserving recognition independence.

These are two repeatable integration examples, not a new accuracy corpus, a
general false-positive-rate estimate, or physical-phone performance measurements.
See `frontend/scripts/verificationImprovements/browserSmoke.md` for execution
scope, the CI gate and recorded limitations.

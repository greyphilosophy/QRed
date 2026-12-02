# Original-pixel primary OCR regression

This checks the empty-crop recovery fix against the same 36 fictional pages
used for issue #266's second-engine evaluation. It uses the existing English
LSTM model only. Every image/arm gets a fresh worker. Recognition receives no
signed wording, word lists, character allowlists, or expected output hints.

The runner uses production OCR, retries, and comparison. As in the original
evaluation, the preparation adapter supplies an untouched pixel copy and the
fixture's borderless geometry. QR searching, desk-edge detection, destructive
watermark cleanup, photo-file reload and camera capture are excluded. Signed
layout can determine which region production retries; all glyphs are read
independently from the original pixels.

## Inputs and setup

Use Node 22 or newer and two worktrees. The baseline must have unmodified runtime
source at `cadb5c0373d2861bee78d75a0f56c77e47087b8c`. Apply the fix to the candidate
worktree. Run `npm ci` in each `frontend` directory. In the candidate frontend,
also install the native canvas bridge without editing package metadata:

```sh
npm install --no-save --package-lock=false @napi-rs/canvas@1.0.2
```

The delivered fix bundle contains `support/benchmarkSecondOcr/score.mjs` and all 36
images under `benchmark-output/stress/corpus/`; no previous archive is required.
Copy the bundled scorer to
`frontend/scripts/benchmarkSecondOcr/score.mjs` in the baseline worktree, creating
that directory if necessary. Its relative import
`../../src/verifier/reviewFindings.js` then uses the baseline's actual review
queue. This adds a benchmark helper without modifying any baseline runtime
source. An existing checkout of the original benchmark already has this file.

`--benchmark` points to that scorer directory. `--corpus` points to the bundle's
`benchmark-output/stress/corpus/manifest.json`. All PNG hashes are checked before
use. No font installation is necessary when using these existing images.

From the candidate frontend, run:

```sh
node scripts/ocrCropRegression/run.mjs \
  --baseline /absolute/path/to/baseline/frontend \
  --benchmark /absolute/path/to/baseline/frontend/scripts/benchmarkSecondOcr \
  --corpus /absolute/path/to/benchmark-output/stress/corpus/manifest.json \
  --output /absolute/path/to/ocr-fix-validation
```

Optional `--filter letter--unchanged--phone-lowres` runs one regression case.
Use a different output directory for each run: `records.jsonl` and summaries
are replaced. Avoid concurrent CPU-heavy tests if comparing recognition costs.
Do not edit production source during the run; the final source check rejects
such runs. `complete.json` is written only after all cases and checks finish.

## Outputs and interpretation

`metadata.json` records dependency versions, model and fixture hashes, runtime
source hashes, HEAD revisions, and patch hashes. A candidate's HEAD alone does
not identify an uncommitted fix: the runtime source hashes and
`candidate-runtime.patch` identify the code actually measured. Baseline and
candidate order alternates across cases to reduce a simple fixed-order bias.

`raw/` retains every call's parameters, input-pixel hashes, transcript, confidence,
word boxes, and time; each final reading/comparison and scored alteration is
retained too. This allows verification that a fallback read exactly the same
pixels after the first crop returned empty. `records.jsonl` contains one score
per case/arm. `summary.json` gives control false differences, review cards,
missed alterations, CER/WER, per-case changes, and recognition/startup timings.

A page-wide warning or unrelated OCR discrepancy does not count as detecting a
known edit. The inherited scorer requires a relevant localized finding, or
reports a uniquely associated text-only finding separately. Low-resolution
degradation is a synthetic JPEG/downsampling stress condition, not a phone
capture or mobile performance measurement. Timings are single-run Node/WASM
observations including PNG transport; initialization is separate. This runner
does not measure battery, browser memory, network download, or real-device
startup and must not be used to claim those results.

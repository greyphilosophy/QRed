# Black-bar height experiment

Measured December 1, 2026 (Pacific time). Related draft: PR #268.

## Finding

Doubling the normal bar from 22 pt to 44 pt did not prevent recovery in this
synthetic fixture. Both the baseline and experimental decoder recovered the
exact original signed payload, and Ed25519 verification passed. The existing
48 pt tall fixture also passed. All six cases passed on each revision.

Before the predictable-position shortcut below, the larger bars caused a
substantial increase in decoding work. The 22 pt
cases finished at `rectified-fast`; every 44 pt and 48 pt case reached the
later `page-aligned` stage. The experimental connection did not provide an
additional successful recovery or a meaningful speed improvement in these
single runs.

The follow-up shortcut tries the existing recovery at the predicted full-page
watermark position early. The 44 pt and 48 pt cases now finish in 0.286–0.380 s
on this host, with the same exact-payload and signature checks. The softened
22 pt case still needs rectified alignment and increases from 0.967 to 1.476 s.
This is a search-order improvement, with a measurable cost when the probe misses.

## Revisions and method

- Baseline: `00d3a8bb9190763c0e80c5d899ab51ce948d76b7` (the PR base).
- Experiment: `7bee402c07c95a4e55327439cbf4df77197e69b7` (PR #268 before adding this test/report).
- A check against current main `b9fc2e43310335ac851b71f663feb09c9e559239`
  found no changes in the QR scanner, PDF helpers, QR construction, seal
  format or core verifier relative to that baseline. Later main changes
  concerned text layout/OCR and were outside the code exercised here.
- Input: the fictional workshop notice under `tests/fixtures/black-banner/`.
  No personal document or photograph was used.
- The 528 pt wide bar stays centered 353 pt from the top of a US Letter page.
  Its white caption is unchanged. For exact doubling, two 11 pt black strips
  extend the existing 22 pt band before the watermark is stamped.
- All inputs use the identical existing signed payload and the production
  watermark renderer at the same 504 x 684 pt rectangle, offset 54 pt from
  the page edges. This holds QR version, mask and data placement constant.
- Render at 144 DPI, apply either no degradation or the existing deterministic
  `simulatePrintPhoto` softening/shading/grain, then add the existing gray frame.
- Call the actual `decodePhoto` entry point with its normal 60-second budget.
  The decoder receives pixels only. Reference bytes and the test public key
  are used only afterward to check exact recovery and verify the signature.
- Assertions also check that the supplied image pixels are unchanged.
- Runs were sequential with one Vitest worker, on Node v24.22.3/Linux and an
  AMD EPYC 9V74 host. Time measures decoding only, excluding PDF rendering
  and signature verification. Each condition was measured once per revision.

## Results

| Bar height | Input | Baseline | Baseline decode time | Experiment | Experiment decode time |
| --- | --- | --- | ---: | --- | ---: |
| 22 pt | Clean | Pass | 0.861 s | Pass | 0.885 s |
| 22 pt | Softened | Pass | 0.924 s | Pass | 0.967 s |
| 44 pt | Clean | Pass | 15.246 s | Pass | 15.053 s |
| 44 pt | Softened | Pass | 16.961 s | Pass | 16.945 s |
| 48 pt | Clean | Pass | 13.878 s | Pass | 13.956 s |
| 48 pt | Softened | Pass | 16.724 s | Pass | 16.772 s |

`Pass` requires both exact payload equality and a valid signature, rather than
merely detecting a QR pattern or parsing plausible bytes.

## Follow-up: predictable full-page watermark position

The full-page watermark's position is defined relative to the paper. The new
`page-aligned-preview` stage runs after the dark seal-sheet preflight and before
`rectified-fast`. It locates the photographed page, tries the existing physical
margin profiles, ranks QR versions using visible public function patterns, and
samples the predicted grid at the input image's native resolution. Opaque
foreground remains missing evidence for the existing erasure decoder.

The probe keeps the existing page-format, orientation, and 97% print-scale
hypotheses. It skips quadrant scoring and deep alignment, and shares a limit of
two candidate decodes across the whole probe. Its cooperative deadline is the
smaller of 1,500 ms and 5% of the photo budget, clamped to the overall deadline.
Cancellation now reaches version scoring, matrix sampling, patched jsQR, and
the mixed error/erasure outlier search. Some low-level operations remain
indivisible; this is not a strict wall-clock guarantee. The worker watchdog
and immediate partial-result checkpoints remain necessary.

All existing later recovery stages remain available after a miss, including
the late deep page-aligned pass. Close-up seal mode and confirmed dark seal
sheets bypass the probe. Partial chunks are deduplicated and retained when a
later scanner finds a different complete seal. Signature verification still
runs in the normal verifier; expected payloads and signing keys never enter
the pixel decoder.

### Measured comparison

These follow-up measurements used the same six inputs and procedure described
above. The code was tested in the working tree based on `1fe06ad` (the preceding
test/report commit); the implementation and this report are committed together
in the same draft. The optional JSON report records the base revision and
whether tracked files differ from that revision.

| Bar height | Input | Before shortcut | With shortcut | Final stage with shortcut |
| --- | --- | ---: | ---: | --- |
| 22 pt | Clean | 0.885 s | 0.352 s | `page-aligned-preview` |
| 22 pt | Softened | 0.967 s | 1.476 s | `rectified-fast` |
| 44 pt | Clean | 15.053 s | 0.296 s | `page-aligned-preview` |
| 44 pt | Softened | 16.945 s | 0.380 s | `page-aligned-preview` |
| 48 pt | Clean | 13.956 s | 0.286 s | `page-aligned-preview` |
| 48 pt | Softened | 16.772 s | 0.363 s | `page-aligned-preview` |

All six cases recovered the exact payload, passed signature verification, and
left the input pixels unchanged. The larger-bar cases also assert that the
final stage is the early preview, without asserting a machine-specific time.
Each timed run used one worker with no competing test/build process.

The softened 22 pt case is an actual early miss, not a misplaced candidate:
diagnostics ranked the correct Letter/54 pt/version-32 grid first for all six
inputs. Trying more coarse candidates did not recover that case. Restricting
the preview to two attempts reduced the extra work, but the final run still
spent approximately 0.514 s in the probe before its usual rectified recovery.
The shortcut therefore improves these broad-obstruction cases without being
a universal speed improvement.

### Validation

Local validation covered 222 distinct tests across 16 files:

- 153 selected decoder, camera, collection, diagnostic, module-aware recovery,
  page-alignment, and black-banner integration tests. These include real curved,
  relocated compact, multipart, and dense-footer photographs, plus shared-deadline
  and partial-checkpoint checks.
- 15 erasure-recovery tests and three preview budget/cancellation tests.
- All 45 watermark-readability acceptance cases, including the new upright A4,
  quarter-turned A4, landscape Letter, and blank-page preview cases.
- The six measured black-bar cases above.

`npm run lint` and `npm run build:pages` passed. This is the selected local
regression coverage and the complete watermark acceptance file, not a claim
that every repository test was run or that physical-print acceptance is done.

## Reproduce

For the current checkout, run `make benchmark BENCHMARK=black-bar-height` from the repository root.
The mandatory regression suite runs without report generation by default; the
benchmark command enables measurement, uses one worker, and keeps artifacts in
a fresh ignored directory. Historical revisions used the filename
`blackBannerSize.experiment.test.js`; keep the historical harness for historical comparisons rather
than assuming this renamed current suite existed at that revision.


From `frontend/` on the experiment branch:

```sh
QRED_BAR_REPORT=/tmp/qred-black-bar-height.json npx vitest run src/qr/blackBannerSize.regression.test.js --maxWorkers=1 --minWorkers=1 --reporter=verbose
```

For the earlier baseline comparison, create a separate worktree at the
baseline SHA and copy the test as it existed at `1fe06ad` into the same path.
That version does not require the new early stage. Install the same locked
dependencies and run the identical command with a separate report path. Keep
both decoder implementations unchanged. The optional report includes each
recovery stage and its elapsed time, without decoded payload bytes.

## Limits

This establishes recovery for one synthetic document, payload, QR placement
and noise model. It does not establish a physical printer/phone success rate,
a maximum tolerable bar height, or device-independent timing. Different bar
positions, QR versions, lighting or blur can change the result. A larger bar
need not produce a strictly monotonic timing change because sampling and
which recovery stages succeed can change.

This experiment checks seal recovery and signature verification. It does not
perform OCR/text comparison or rerun the sealing layout planner to choose a
new watermark arrangement. No production merge or deployment is part of it.

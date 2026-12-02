# Black-bar height experiment

Measured December 1, 2026 (Pacific time). Related draft: PR #268.

## Finding

Doubling the normal bar from 22 pt to 44 pt did not prevent recovery in this
synthetic fixture. Both the baseline and experimental decoder recovered the
exact original signed payload, and Ed25519 verification passed. The existing
48 pt tall fixture also passed. All six cases passed on each revision.

The larger bars caused a substantial increase in decoding work. The 22 pt
cases finished at `rectified-fast`; every 44 pt and 48 pt case reached the
later `page-aligned` stage. The experimental connection did not provide an
additional successful recovery or a meaningful speed improvement in these
single runs.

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

## Reproduce

From `frontend/` on the experiment branch:

```sh
QRED_BAR_REPORT=/tmp/qred-black-bar-height.json npx vitest run src/qr/blackBannerSize.experiment.test.js --maxWorkers=1 --minWorkers=1 --reporter=verbose
```

For a baseline comparison, create a separate worktree at the baseline SHA,
copy this test into the same path, install the same locked dependencies, and
run the identical command with a separate report path. Keep both decoder
implementations unchanged. The optional report includes each recovery stage
and its elapsed time, without decoded payload bytes.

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

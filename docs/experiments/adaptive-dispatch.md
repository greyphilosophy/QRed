# Adaptive photo-decoder dispatch experiment

Measured December 1, 2026 (Pacific time). Related draft: PR #268.

## Finding

Sharing page observations and promoting methods with positive image evidence
preserved recovery across these eight fixture cases. Both revisions recovered
the exact signed payloads in all seven positive cases; the blank page produced
no seal. Signature verification, wrong-key rejection, unchanged input pixels,
and all four multipart checkpoints passed on both revisions.

The largest observed reductions came from trying compact and curved recovery
earlier, and returning immediately when the initial dark-footer probe already
had a complete original seal. The blank-page case took 0.187 s longer. These
are single-run observations on synthetic fixtures, not statistical estimates
or a guarantee that every image will become faster.

The baseline already contains the predictable-position shortcut described in
[the black-bar experiment](black-bar-height.md). This comparison measures the
incremental shared-preparation and adaptive-dispatch change, not the earlier
large improvement for broad black bars.

## Revisions and measurement

- Baseline: `656236e4da852402471a506765ba69e1ee437dda`.
- Candidate: the adaptive implementation subsequently committed as
  `b870af347b6623053030f26b7b244bba09a03e62`. It was measured in a working tree
  based on the baseline revision, so its generated report records
  `trackedChanges: true`; the baseline report records `false`. The timings
  below describe that commit, before later review fixes in this draft.
- The identical [benchmark](../../frontend/src/qr/adaptiveDispatch.regression.test.js)
  ran on both revisions. All eight input pixel SHA-256 hashes matched across
  the final reports.
- Each case calls the real `decodePhoto` entry point with its normal 60-second
  budget. The decoder receives pixels only. Expected payloads, document
  content, and verification keys are assertion oracles outside the decoder.
- Runs used one Vitest worker on Node v24.22.3/Linux, sequentially, with no
  competing test or build process. The baseline ran first. After a paired run,
  the candidate alone was rerun following the final deadline/source-guard
  review fixes; the table uses that final candidate output and the retained
  paired baseline.
- Timing starts immediately before `decodePhoto` and ends when it returns.
  It includes image inspection, preparation, all attempted methods, and
  stage/decision/checkpoint callback bookkeeping. It excludes fixture loading
  or rendering, image hashing, signature verification, and report writing.
- These are whole-dispatcher measurements. They do not separately quantify
  savings from cached preparation and savings from changed method order.

## Inputs and results

The two bar cases use the same existing payload and watermark rectangle. Both
receive the existing deterministic print/photo softening and gray frame. The
44 pt bar is exactly twice the normal 22 pt height, made by extending the
original bar before stamping the unchanged watermark.

The curved case uses the existing shadowed-print helper with 3% bow. Compact
and multipart cases use existing workshop fixtures. The relocated case moves
the same compact-seal pixels into the upper-right part of a blank image; only
fixture construction knows that crop, and the complete image enters the
dispatcher. The dense-footer case is the existing 2550 × 4200 invoice image.
Its payload digest was independently pinned from the separate footer crop
using plain jsQR and verified with the existing fixture public key. The blank
case is white paper surrounded by the existing gray frame.

| Case | Baseline | Adaptive | Change | Final adaptive stage |
| --- | ---: | ---: | ---: | --- |
| 22 pt bar, softened | 1.634 s | 1.584 s | −0.050 s | `rectified-fast` |
| 44 pt bar, softened | 0.445 s | 0.400 s | −0.045 s | `page-aligned-preview` |
| Curved, shadowed watermark | 0.874 s | 0.494 s | −0.380 s | `curved-page` |
| Compact statement | 2.263 s | 0.675 s | −1.588 s | `watermark-regions` |
| Compact seal, relocated | 1.196 s | 0.590 s | −0.606 s | `watermark-regions` |
| Multipart, oblique | 3.321 s | 3.129 s | −0.192 s | `watermark-regions` |
| Dense footer | 1.374 s | 0.202 s | −1.172 s | `footer` |
| Blank page | 8.584 s | 8.771 s | +0.187 s | `qr-modules` (no recovery) |

All positive rows require the exact expected seal-byte digests and a valid
signature, and also reject the deliberately wrong public key. The multipart
case recovers all four seals and reports progress counts `[1, 2, 3, 4]` on both
revisions. The blank row requires no recovered seal and a feedback result.
Every row checks that the supplied pixels remain unchanged. The benchmark
asserts recovery invariants without machine-specific timing thresholds.

## What the traces show

- Both bar images have promising full-page function-pattern evidence. The
  44 pt case recovers in the early preview. The 22 pt case still misses there
  and requires rectified recovery, so promising evidence is not a prediction
  of certain success.
- The curved outline promotes `curved-page` ahead of straight rectification;
  this case then recovers without the preceding straight-page attempts.
- Compact-region evidence promotes `watermark-regions` in both compact cases.
  The relocated seal recovers even though the page-based candidate reports
  `unavailable` with reason `no-page`.
- The initial footer probe recovers the dense invoice's complete original seal
  and returns. The baseline continued into several later methods before its
  final footer result.
- Weak full-page evidence on the multipart image remains `uncertain`. Normal
  rectified, preview, ordinary-QR, footer, and regional fallbacks remain in the
  trace, and the complete multipart recovery is retained.
- The blank image also remains uncertain. Regional, curved, deferred preview,
  wide/deep page-aligned, and general-QR attempts remain available. Its longer
  run demonstrates that shared inspection and conservative scheduling can
  add overhead when no method succeeds.

Decision telemetry contains only stage, decision, reason, and elapsed time.
It describes observed prerequisites, scheduling, and decode outcomes; it is
not a calibrated probability of success. Small timing differences, including
the two bar rows and the blank-page increase, need repeated measurements to
separate implementation effects from runtime variation.

## Follow-up merge review

Review after the timed candidate found two integration gaps in the original
module-aware erasure fallback. Its recovered payload omitted the QR location,
which downstream masking and multi-code page collection require. It also
checked cancellation around recovery without forwarding that callback into
the shared erasure solver. The follow-up retains the candidate's measured
mapping for all eight jsQR location fields and forwards the callback.

The focused `moduleAwareErasure.integration.test.js` regression uses a signed
version-20 pale QR crossed by an opaque band and explicitly requires the
erasure-recovered path. Upright and rotated/resized cases compare all returned
coordinates with an independently decoded high-contrast reference, verify
the exact signed payload and wrong-key rejection, and check masking and
unchanged source pixels. A mixed conventional/pale two-code page exercises
actual multipart collection and sealing preflight. A separate helper check
expires the deadline during the real erasure solver. These checks supplement
the timing experiment; they do not change the historical timings above.

The identical tests run against `656236e` fail the cancellation assertion,
both optical-location assertions, and multipart caller integration. That
multipart fixture recovered both pieces before the fix but returned
`limited: true` and failed sealing preflight; the fixed result is
`limited: false` with successful preflight. This demonstrates a location and
completion-contract defect, not measured chunk loss in that fixture.

## Reproduce

For the current checkout, run `make benchmark BENCHMARK=adaptive-dispatch` from the repository root.
The mandatory regression suite runs without report generation by default; the
benchmark command enables measurement, uses one worker, and keeps artifacts in
a fresh ignored directory. Historical revisions used the filename
`adaptiveDispatch.experiment.test.js`; keep the historical harness for historical comparisons rather
than assuming this renamed current suite existed at that revision.


From `frontend/` on the experiment branch:

```sh
QRED_ADAPTIVE_REPORT=/tmp/qred-adaptive-dispatch.json npx vitest run src/qr/adaptiveDispatch.regression.test.js --maxWorkers=1 --minWorkers=1 --reporter=verbose
```

Create a separate worktree at the baseline SHA, copy the benchmark file into
the same path unchanged, and use the same locked dependencies. Run the same
command sequentially with a different report path. The older decoder ignores
the optional decision callback. The JSON reports include input hashes,
recovery assertions, stages, checkpoint counts, decisions, and elapsed times,
without recovered payload bytes. Compare hashes before comparing timings.

## Limits

This small suite samples several existing fixture families rather than every
layout, payload, QR version, print defect, or lighting condition. Each reported
condition has one measurement per revision, without randomized order or a
statistical uncertainty estimate. It establishes no physical printer/phone
success rate, device-independent timing, or general absence of regressions.
It does not perform OCR or compare recognized document text. No production
merge or deployment is part of this experiment.

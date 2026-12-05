# CI sharding and coverage

QRed CI balances slow browser/OCR tests across separate isolated GitHub runners. The main
source of truth for selection is `.github/workflows/ci.yml`.

## Changes in this optimization

- `frontend-build` performs lint, regression catalog validation, and the production build.
- `frontend-fast-tests` runs the unchanged `npm run test:fast` test-file selection across two Vitest shards (`1/2` and `2/2`). Heavy PDF/QR tests remain in their own required jobs. No intra-runner worker limit was raised.
- The photo suite keeps the expensive freshly stamped legal-footer cases isolated, moves the four guided offline-review cases to the existing network-privacy runner, and keeps the other photo/camera cases in separate jobs. This reuses an existing runner rather than adding a shard.
- Two browser shards separately exercise the original sealing-OCR and exact-file verification acceptance tests.
- The sealing/OCR acceptance suite runs in three isolated fixture-specific jobs, **each with one real OCR worker** and all original negative controls. An aggregate gate preserves the required `Fresh sealing through final OCR review` check; the complementary selector catches future test names and an ownership guard checks the existing 18 cases.

## Test completeness

`ci-test-coverage` runs pytest collection for every E2E matrix selector, including
`-k` filters and the catch-all shard, and checks that each fully collected
parameterized test ID is selected exactly once. It fails for missing, duplicated,
empty, or unrecognized shards; it also unit-tests the validator's negative cases.
New tests in the catch-all remain automatically included, and new tests in explicitly
assigned files are caught by the same guard.

Vitest's built-in `--shard=1/2` and `--shard=2/2` select complementary sets of
files from the existing `test:fast` command. Both shard jobs must succeed; neither
runs PDF/QR heavy acceptance tests, which remain independent CI jobs.

## Evidence, baseline, and limits

Before this change, recent successful CI runs took roughly 6–9 minutes wall-clock.
The slowest photo job ran 36 cases in about 5–8.5 minutes; the broad frontend
unit/test/build job ran roughly 3–5 minutes, and combined browser OCR/exact-PDF
acceptance took roughly 2.4–5.2 minutes.

The new topology is intended to shorten the wall-clock critical path, not reduce
test coverage. Compare completed, successful runs rather than counting setup jobs
or assuming test CPU time scales linearly. Runner queue time, caching and OCR
deadline variability can affect results. Do not weaken tests or change product
timeout requirements to achieve a faster CI number.

Prior successful examples:
https://github.com/greyphilosophy/QRed/actions/runs/47400815342
https://github.com/greyphilosophy/QRed/actions/runs/47473902730

## Second-pass photo balance (Dec 5)

The four guided verification scenarios were approximately 18–20 seconds each in the previous 18-case `photo-other` job; the remainder of that job has 14 cases. Reuse the network-privacy runner to shorten the critical path without removing a single test. Its explicit pytest selectors include the entire network suite and only the guided photo test; `photo-other` excludes that test while `photo-intensive` still selects freshly stamped photo cases. The collection checker asserts every parameterized browser test remains assigned once. The main CI workflow's deployed-site smoke negative controls are preserved while merging this earlier PR against newer `main`.

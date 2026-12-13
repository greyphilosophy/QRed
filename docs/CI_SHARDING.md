# CI sharding and coverage

QRed CI balances slow browser/OCR tests across separate isolated GitHub runners. The main
source of truth for selection is [`tests/selection.json`](../tests/selection.json) and the [test inventory](TEST_INVENTORY.md). The workflow retains its job names and runner topology; the shared runner owns argument arrays.

## Changes in this optimization

- `frontend-build` performs lint, regression catalog validation, and the production build.
- `frontend-fast-tests` runs the unchanged `npm run test:fast` test-file selection across two Vitest shards (`1/2` and `2/2`). Heavy PDF/QR tests remain in their own required jobs. No intra-runner worker limit was raised.
- The photo suite keeps the expensive freshly stamped legal-footer cases isolated, moves the four guided offline-review cases to the existing network-privacy runner, and keeps the other photo/camera cases in separate jobs. This reuses an existing runner rather than adding a shard.
- Two browser shards separately exercise the original sealing-OCR and exact-file verification acceptance tests.
- The sealing/OCR acceptance suite runs in three isolated, workload-balanced jobs, **each with one real OCR worker** and all original negative controls. An aggregate gate preserves the required `Fresh sealing through final OCR review` check; the complementary selector catches future test names and an ownership guard checks the existing 18 cases.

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

## OCR shard rebalance (Dec 5)

The successful run [47565163217](https://github.com/greyphilosophy/QRed/actions/runs/47565163217) reported Vitest durations of 140.38 s (8 identifier cases), 20.07 s (4 illustrated cases), and 86.61 s (6 clear/other cases). The alias, removal, and addition identifier edits each consumed roughly 18 seconds. Move only those three cases into the illustrated-and-edits job, keeping the same three single-worker runners, required aggregate gate, and all 18 tests. The guard now expects 5/7/6 cases and checks overlapping title classifications. The estimated longest test-execution duration falls from ~140 s to ~87 s on the prior run's timings; this is a prediction, not a measured wall-clock improvement. Validate the new distribution and full CI before merging.

## Browser module organization

The former deployment and photo modules are now split by responsibility.
The browser job names are stable. The selection plan groups complete modules
with shorter jobs to balance elapsed time while keeping shared fixtures together.

| Job | Browser coverage |
| --- | --- |
| `deployment-document` | Key management, PDF sealing and rendered QR uploads |
| `pdf-home` | Home PDF loading and camera scanning |
| `pdf-standalone` | Standalone PDF loading, both watermark exact-file routes and the W3C birth credential and PDF417 module |
| `exact-pdf-browser` | Both seal-sheet exact-file routes |
| `auth-and-corrupt` | Stateless accounts, corrupt PDFs and photo OCR accuracy |
| `photo-intensive` | Freshly sealed document photos |
| `network-privacy` | Network privacy and guided photo review |
| `photo-other` | Offline photos and remaining review cases |

Key management renders signed PDFs with Poppler, which the document job
already installs. The catch-all retains static endpoints and new unassigned
files. The collection guard checks every parameterized case across all jobs
and verifies Poppler setup against the collected files’ inventory entries.

## Browser balance and timing reports

On [PR #468](https://github.com/greyphilosophy/QRed/actions/runs/49054511085)
the catch-all took 225 seconds and `pdf-standalone` took 106 seconds. Moving
`test_vc_birth_credential.py` as a unit put eight cases on the shorter job.
At the time of the move the two jobs collected 58 and 11 cases respectively,
with all 219 browser cases assigned once across 15 jobs.

After a successful first attempt, **CI timing report** runs separately from
the required CI checks. Open its Actions summary for each job’s start delay
(including dependencies and runner availability), duration including setup,
and prior median. The report compares PRs with PRs and pushes with pushes.
It looks back up to four earlier successful first attempts of that workflow
and keeps those with the same browser job names. A browser job that takes
at least 1.5 times the current browser median and at least 30 seconds longer
gets an advisory warning. Check for a repeated gap before moving tests.

The `ci-timing-<run id>` artifact keeps the timing data for 30 days. The
report uses the reporting workflow’s default-branch SHA and a read-only
token for run and job metadata. It never checks out the PR head or downloads
its artifacts.

## PDF integration timeouts

The Latin/CJK PDF integrity case loads a PDF, signs and verifies it, then
extracts the stamped text. Two CI runs exceeded the five-second Vitest
default ([#1406](https://github.com/greyphilosophy/QRed/actions/runs/48850600904/job/150214679956)
and [#1427](https://github.com/greyphilosophy/QRed/actions/runs/48933971552/job/150502706431)).
The plaintext seal round trip also exceeded five seconds on three cold starts.
The 300 dpi footer test hit the same timeout both in the suite and in isolation.
These three cases now allow ten seconds each. The suite default, pixel and
signature assertions, and application scanner deadlines are unchanged.

## Inventory-backed guard execution

The existing frontend-build job executes every inventoried Node repository
test through the shared selection runner. The existing E2E coverage job does
the same for Python unittest files and verifies that actual pytest collection
matches the browser inventory. New registered repository guards are picked up
automatically, without separate workflow entries. Heavy/frontend/acceptance
and browser runner names and counts are unchanged. The layout watermark
selector takes precedence if a future test title also contains the footer
marker; the original title assignments are unchanged.

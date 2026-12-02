> Historical empty-crop-only evaluation. For the combined implementation and final validation, see [Verification improvements](../verificationImprovements/RESULTS.md). The measurements below retain their original earlier scope.

# Empty-crop recovery: measured regression results

Run date: 2026-12-02. Baseline:
`cadb5c0373d2861bee78d75a0f56c77e47087b8c`. Candidate: the local primary-reader
fix on that base; its runtime-source fingerprint was
`901d50259ef0a2d0ef8ae3482ce80c2fc528198ff22e56eac12b42eb76d75f84`.
The saved `candidate-runtime.patch` and `metadata.json` identify the exact
uncommitted code measured. Production source remained unchanged during the run.

## Accuracy

The 36 fictional cases contain nine unchanged controls, 27 deliberately altered
pages, and 30 altered sites. Each arm used a fresh primary LSTM worker and the
same original image bytes; baseline/candidate run order alternated per case.

| Measurement | Baseline | With empty-crop recovery |
| --- | ---: | ---: |
| False semantic difference groups on nine controls | 8 | 7 |
| Review cards on nine controls | 8 | 7 |
| Controls needing any review | 3/9 | 3/9 |
| Correctly associated altered sites | 29/30 | 29/30 |
| Spatially localized altered sites | 28/30 | 28/30 |
| Text-only associated altered sites | 1/30 | 1/30 |
| Silently accepted altered pages | 0/27 | 0/27 |
| Review cards across all 36 cases | 64 | 61 |
| Character edits against visible ground truth | 123/11,664 | 60/11,664 |
| Character error rate | 1.055% | 0.514% |
| Word edits against visible ground truth | 39/1,704 | 33/1,704 |

The improvement comes from recovering `Orientation Complete` on three
low-resolution letter cases: the unchanged page, the year-edited page, and the
page with the faint added charge. These recoveries remove one unrelated banner
finding per page. All 30 edited sites retain exactly the same individual
detection/localization outcome as before. The 2037-to-2032 edits, changed status,
deleted negation/line, and swapped invoice amounts remain detectable.

The faint added `Additional charge: 720.00` on the low-resolution letter is
still missed. Recovering its unrelated banner does not count as detecting
that addition. The page still has other discrepancies, so it is not silently
accepted, but its addition remains an unresolved limitation.

The first page OCR transcript and geometry were identical between both arms
on every case. Final word-text sequences changed only on the three banner
cases. Each of the five fallback calls was preceded by a zero-word crop with
the exact same PNG and decoded pixel hashes. No signed-text hints entered OCR.

## Extra work and timing

Five of 36 pages made one additional crop call; the other 31 made no extra OCR
calls. Three calls recovered a missing banner. Two reread already observed
faint additions on clean pages and did not change the final transcript or score.
There were no added workers or models.

| Observed cost | Value |
| --- | ---: |
| Additional recognition calls | 5 total |
| Additional crop pixels | 186,496 total |
| Direct additional-call time | 50.5–65.7 ms each |
| Median additional-call time | 64.3 ms |
| Total additional-call time | 306.9 ms |
| Additional-call time averaged over all 36 pages | 8.5 ms/page |
| Median complete reader time, baseline → candidate | 858.7 → 859.7 ms |
| Median preparation time, baseline → candidate | 204.4 → 204.9 ms |

Recognition timing includes PNG encoding and Node worker transport. Preparation
is measured separately. Individual whole-reader deltas include host/runtime
noise; the five directly timed additional calls describe the extra work more
clearly than comparing independent medians. This single run does not establish
a general speed percentage or mobile cost.

The implementation allows at most two such fallback calls per page, within the
shared 12-call, 2.5-million-pixel and three-second cooperative limits for the
text-retry stage. Those limits exclude the initial page and navigation-caption
reads. An extra recovery call uses the same budget and can displace a later
crop when the shared ceiling is reached. It reuses the existing crop and worker.
The original-pixel raster is
not inverted, whitened or replaced by expected text. It only changes the
threshold factor for a crop whose ordinary reading was empty, restores the
ordinary setting afterward, and retains the existing confidence/conflict rules.

## Scope and evidence

The delivered bundle's raw run is `validation/paired/` (the workspace run is
`ocr-fix-validation/paired/`). Its `summary.json` and
`records.jsonl` contain all scores, `raw/` contains all engine calls and final
readings/comparisons, `metadata.json` identifies code/runtime/input hashes,
`complete.json` confirms completion and stable production source, and
`audit.json` records the independent paired-output checks described above.

This is the same synthetic corpus and original-copy preparation adapter used
in the earlier evaluation. It excludes QR search, desk detection, camera capture
and retained native-file loading. It is a targeted regression, not a fresh
held-out study or a guarantee that all pale text will be recovered. Browser
memory, real-phone startup, battery use, thermal throttling and network costs
were not measured here. The application continues using its existing model
assets; the fallback does not introduce the legacy model or a second worker.

# QRed verification improvements and measured results

## Outcome

The changes address invalid QR candidates, empty OCR line crops, recovered words
being appended in the wrong place, and unlocated faint marks. The QR, crop-retry,
and ordering corrections are part of the normal application flow. Bounded ink
inspection is implemented behind `VITE_ENABLE_INK_DISCOVERY=true` and remains
**off by default** because its review burden and device costs need more testing.

No second OCR engine or legacy English model was added. The improvements preserve
independent recognition and the existing distinction between a valid signature,
an observed text difference, and something requiring human inspection. Nothing
has been merged or deployed. The final validation and local revision record
appear below.

## Implemented behavior

**QR recovery can continue after a provably invalid candidate.** With an
independently supplied key matching a local seal, or an already trusted authority,
the worker verifies a recovered candidate and resumes the existing optical stages
if that candidate is invalid. Recovery retains one frame and one overall deadline,
with bounded candidate checks. If recovery fails, the first invalid reading remains
available.

Missing or mismatched keys retain the existing unverified/invalid outcome. A
key is never trusted merely because it appears in a seal. An **optional issuer-public-key
entry is now available before scanning** in both application entry points, with
the key passed into file, camera, and retake flows. This makes the measured
known-key behavior accessible before a successful scan.

**Empty line crops get a bounded fallback.** If stronger thresholding returns
no words, the same original-pixel crop can be retried with the gentler page
setting. This uses the existing model, shared time/pixel/call limits, and at most
two empty-crop retries. Nonempty readings retain the existing confidence and
conflict checks; no expected wording enters recognition.

The existing OCR retry deadline is cooperative: a recognition already in flight
can finish after it. The optional ink worker also has a terminating client
watchdog. These retry limits do not bound initial whole-page OCR or the entire
verification session.

**Recovered words need a credible observed position.** A new helper inserts a
recovered row using existing word geometry while preserving untouched word order.
Columns, tables, overlaps, invalid coordinates, or separated fragments result in
“Reading location needs review,” with the machine reading retained. The helper
does not globally sort words or select text by resemblance to signed wording.

**Optional ink inspection preserves uncertainty.** The worker searches bounded
tiles of original pixels outside observed word boxes. Its inputs are
pixels, word boxes, and confidences—not recognized strings, signed wording,
signed layout, or known edit locations. Candidate regions become “Unread text or
marks” inspections without changing the transcript. Exhausted allowance or an
unavailable worker produces an explicit incomplete inspection. Source decoding
also observes cancellation and the shared deadline, preserving completed OCR
when optional work cannot finish. Implementation and reproduction commands are
documented in [README.md](README.md).

## Corpus and measurement boundaries

The faint-ink matrix contains **198 fictional images: 42 unchanged and 156
altered**. It has two templates and **two added phrases**: “Additional charge:
720.00” at 90 sites and “Approved for unrestricted release.” at 66 sites. This
corrects the earlier report's single-phrase limitation. Repeated darkness and
image-degradation variants still provide limited document diversity.

The completed ink run reuses saved independent `primary-fix-pipeline` OCR words.
It makes **zero recognition calls** and preserves every transcript. Known text
and addition geometry enter only posthoc scoring. Original PNG/RGBA hashes,
baseline records, preserved crops, and runtime-source fingerprints were checked.
Both detector policies run independently with no threshold retuning. See
[ink provenance](measurements/ink/metadata.json) and
[complete replay](measurements/ink/replay.json).

## QR recovery results

QR success requires both exact recovered payload bytes and a valid signature.
The recovery worker receives pixels and, for the known-key condition, a public
key; the expected payload is withheld until scoring.

| Completed run | Valid exact payloads | Median | P95 |
|---|---:|---:|---:|
| Main matrix, known key | 174/174 | 343.4 ms | 884.7 ms |
| Dense seals, known key | 8/9 | 1,812.8 ms | 18,009.0 ms |
| Dense seals, no key during recovery | 2/9 | 395.3 ms | 18,738.6 ms |

The saved main baseline recovered **1/9 dense seals and 174/174 ordinary seals**.
The new recovery therefore improves the dense stress family without losing an
ordinary recovery. Python independently verified all 182 successful known-key
payloads with Ed25519, separately from QRed's verifier. In the no-key condition,
the benchmark supplies a scoring key only after recovery; the application still
needs a trusted key before showing an authenticated result.

Timings exclude worker initialization and PNG decoding. All valid recoveries
finished within the 60-second allowance, with no worker errors or pixel changes.
The dense known-key failure is
`density--letter--visual--w006--a000--lowres`. In the no-key condition, six other
cases returned invalid payloads, so its shorter median includes unsuccessful
outcomes. These runs do not measure QR-absent false decodes. Evidence:
[main known-key](measurements/qr/main-known.json),
[dense known-key](measurements/qr/dense-known.json), and
[dense no-key](measurements/qr/dense-no-key.json).

New elapsed time includes verification before recovery returns; the saved
baseline timing ended before its posthoc signature check. These observations
do not establish statistical speed equivalence or isolate verification cost.

## Fresh OCR and actual-preparation checks

A fresh paired run evaluated **36 images / 72 arm evaluations**, with discovery
disabled: nine controls and 27 altered pages containing 30 alteration sites.
Each arm/case initialized a fresh primary worker, with alternating arm order and
identical original pixels. Runtime sources remained unchanged.

| Measure | Baseline | Candidate |
|---|---:|---:|
| False control difference groups | 8 | 7 |
| Total review cards | 64 | 61 |
| Detected alteration sites | 29/30 | 29/30 |
| Character error rate | 1.0545% | 0.5144% |
| Word error rate | 2.2887% | 1.9366% |

Both arms produced 28 localized detections, one text-only detection, and one
faint-addition miss. Final median worker preparation was 211.8→205.9 ms;
pipeline time was 876.5→869.4 ms. Paired median changes were −2.27 ms pipeline
and +1.39 ms recognition. Five fallback calls consumed 297.7 ms recognition.
The earlier run's paired pipeline change was +5.12 ms; this variation prevents
a stable speedup or latency-equivalence claim from these single-host runs.

The harness uses an original-copy preparation bridge: QR search, desk detection,
camera capture, and native-file reopening are excluded. Signed layout may
schedule crops; signed wording never enters the engine. Evidence:
[fresh OCR summary](measurements/ocr-mixed/summary.json) and
[protocol](measurements/ocr-mixed/metadata.json).

A separate **12-case actual-preparation** check matched the earlier main result:
3/8 alterations detected, three false control cards, 12 total cards, and 3.8722%
character error. It shows no accuracy gain or loss on that harder subset with
discovery disabled; five alterations remain missed. Evidence:
[actual-preparation summary](measurements/ocr-integration/summary.json).

## Reading-order results and qualification

The saved-output reading-order replay starts from the earlier **strict
independent-crop acceptance arm**, where accepted new words were appended.
It evaluates placement and comparison without rerunning OCR.

| Measure | Before | After |
|---|---:|---:|
| False text-difference groups/cards on 42 controls | 42 | 38 |
| Review cards across 198 images | 240 | 228 |
| Localized alterations credited by the old strict text scorer | 78 | 77 |
| Altered pages without any review signal | 31 | 31 |

The **78→77 result is an intentional conservative tradeoff**. One altered policy
yielded only `aved for`, in small word boxes separated by a large gap. The guard
keeps that evidence as an inspection instead of inventing its transcript position.
The old strict text scorer does not credit that partial-reading inspection as a
localized text detection. The page remains reviewable; the addition's full
wording was never independently recovered.

Three unchanged banner cases demonstrate the actual fix: text observed near the
page middle no longer appears after the footer. Missing `Orientation` remains
missing where only `Complete` was read, and an unrelated `year`→`vear:` error
remains. Ten cases changed scored outcomes. Full-suite testing also found that
an unrelated wide-gap header rejected a locally well-anchored banner. The final
guard excludes such rows as local anchors without rejecting the whole page;
ambiguous crops/adjacent rows remain guarded. **116 targeted tests passed**,
including real normal/tall banners with unchanged and altered text. Final replay
matches all 198 earlier metric records. Evidence:
[reading-order replay](measurements/reading-order/replay.json) and
[regression log](measurements/reading-order-black-banner-after.log).

## Ink-inspection results

The baseline for this replay is the original primary-fix comparison: **39 control
cards and 62 localized alteration flags**. It differs from the strict-crop arm
above. Their gains must not be added together or presented as a fresh combined
pipeline result.

Two allowances were evaluated: a standalone diagnostic allowance of 2.5 million
processed pixels/3 seconds, and the remainder after subtracting saved OCR retry
pixels/time. Missing metrics would be reported as unevaluated; none were missing.
The shared policy reconstructs earlier timing, excluding new source reopening,
browser worker startup/transfer, and post-retry comparison overhead.

| Measure | Primary baseline | Standalone | Shared remainder |
|---|---:|---:|---:|
| Localized alteration signals, of 156 | 62 | 138 | 138 |
| Missed or unlocated alterations | 94 | 18 | 18 |
| Paired-control-new rescues | — | 76 | 76 |
| Unchanged-control review cards | 39 | 51 | 62 |
| Unchanged pages requiring review | 21/42 | 21/42 | 21/42 |
| Completed inspections | — | 189/198 | 93/198 |

All **396 policy invocations** completed. Both reproduced the frozen Python
detector's candidate geometry and ink statistics on **198/198 images**, returning
159 regions on 101 pages. There were no source-drift or integrity failures.

Localization requires at least 25% overlap with the addition, area no more than
six times its area, and additional width/height limits. Broad page warnings
receive no site credit. A rescue must also be absent from the paired unchanged
control's existing findings and qualifying candidates. All 76 new rescues survive
that control check.

The **138 sites are review signals, not accurate transcriptions or proven
additions**. Both policies added 12 localized control cards; shared-budget
incompleteness added another 11. Standalone partial inspections comprised nine
candidate-limit cases. Shared partial inspections comprised eight candidate-limit
and **97 pixel-limit cases**. Identical candidate output here does not establish
that reduced coverage is harmless elsewhere. Every miss and incomplete result
is retained in the [summary](measurements/ink/summary.json) and
[case records](measurements/ink/records.jsonl).

## Cost, offline operation, and recommendation

Median elapsed detector replay was **297.7 ms standalone / 293.9 ms shared**;
P95 was **361.4 / 347.4 ms**. These figures include integrity hashing and omit
browser startup and transfers. Peak counted arrays were **16,548,800 bytes**,
including one RGBA tile; reusable scratch alone was **10,533,056 bytes**.
The original decoded image, display canvas, OCR worker, JS objects, and browser
runtime are additional. Whole-process RSS, **306,432 KiB**, includes the entire
Node harness and is not marginal detector memory.

No additional learned-model download, cache, or initialization is introduced.
The existing OCR model remains; this replay cannot establish new recognition
speed, real-phone latency, battery use, thermal behavior, or complete offline
readiness. Those need device/browser measurements beyond these desktop results.

Keep the QR recovery and conservative reading-order corrections in the normal
path after final validation. Keep ink discovery **opt-in** while measuring
actual preparation, mobile resource use, partial coverage, and review burden on
broader documents. Light watermarks remain sensible for readability, but **13%
gray is not a safe classification rule**: pale additions can require review,
and a pale region must not be silently dismissed as a watermark.

## Final validation record

The fresh mixed-document comparison uses
`benchmark-output/stress/corpus/manifest.json`, with an explicit **36-case count
assertion**. `ocr-corpus/manifest.json` is a 24-case pilot; its stopped initial
attempt is preserved separately and excluded. Measurement links here resolve
inside the delivered bundle.

| Final check | Recorded result |
|---|---|
| Fresh paired 36-case OCR run | Complete, 72 arm evaluations; results and scope above. |
| 12-case actual-preparation check | Complete; matches earlier main accuracy and review workload. |
| Full automated suite and lint | `npm test`: **1,785/1,785 tests in 140 files passed** on final runtime code. `npm run lint`: **zero errors or warnings**, matching the clean baseline. |
| Production build | `VITE_ENABLE_INK_DISCOVERY=false npm run build:pages` passed. The optional ink worker is **6,321 bytes** (2,807-byte gzip estimate); additional learned-model bytes are **zero**. The separate smoke bundle also built successfully. |
| Browser checks | **Environment-blocked before application execution.** The local Chromium executable is missing, its official installer returned HTTP 403, and the cloud browser could not access the local preview. Its fallback was blocked by browser URL policy. The reproducible harness is supplied; browser worker, offline and mobile-layout results are **not verified**. |
| Local commit | Source and regression changes are recorded on `fix/verification-recovery-and-ink-review`; the exact local commit is in the delivery manifest. No merge, deployment or remote write. |

The first full run exposed the two banner-placement regressions described above; both were fixed before the final 1,785-test run. The browser limitation is an execution-environment limitation, not a passed gate. See [validation](measurements/verification.json), [independent audit](measurements/independent-audit.json), [asset sizes](measurements/asset-sizes.json), and [browser status](measurements/browser/report.json).

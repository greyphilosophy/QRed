# Test inventory

The central file-level inventory is [tests/inventory.json](../tests/inventory.json).
It records the repository's tests regardless of which CI job runs them. Keep
tests beside their existing implementations; this phase does not move tests,
change selectors, change test assertions, or alter product code.

## Read the inventory

- `schema`: version of the inventory format.
- `suites`: sorted repository-relative paths, grouped by the actual runner:
  Vitest (frontend, Worker, frontend scripts), pytest (browser tests),
  Node's built-in test runner (repository checks), and Python unittest (tooling).
  A file can contain several different levels or features and many test cases.
  Classifications describe the file, not every assertion within it.
- `nonSuites`: explicit, explained exceptions for test-like filenames that are
  templates, not independently runnable test suites.
- `standaloneChecks`: known nonstandard smoke checks, diagnostics, benchmarks,
  and the physical acceptance protocol, with execution mode and purpose.
  A listed manual/physical check is not evidence that it has been executed.
  These entries are maintained explicitly; the validator checks their paths
  and metadata, not whether every possible diagnostic script is listed.
- `taxonomy`: controlled vocabulary for feature, level, and resource labels.
- `classifications`: one entry keyed by each runnable suite or standalone check's
  exact path, with nonempty, unique, sorted arrays `features`, `levels`,
  `resources`. Non-suite exceptions are intentionally not classified as tests.

## Classification policy

Features are product capabilities or cross-cutting concerns: for example OCR,
watermarks, security, privacy, offline use, and performance. Tag multiple
features when the suite protects more than one workflow. Use the vocabulary in
the inventory, not arbitrary synonyms.

Levels describe the strongest *kind of evidence* a file contains, not CI cost:
unit (focused behavior, possibly mocked), integration (real component handoffs),
acceptance (business/verification requirements using meaningful controls),
e2e (actual browser workflows), performance (measurement/resource checks), and
physical (real printer and phone protocol). Mixed files may have multiple labels.
An experiment can contain mandatory integration regressions; classifying it
does not remove it from CI.

Resources are known execution prerequisites and notable capabilities, not an
exhaustive dependency declaration or a prediction of duration. Node/Python,
Chromium, built-app and Git denote runtime/environment needs. OCR-model is for
known real OCR execution, not every file tagged OCR; native-canvas, pdf-raster,
Poppler and large-raster describe known extra needs. The native-openssl
check uses a [separate Linux build](FIPS_READINESS.md#reproduce-the-engineering-check) of the provider and test helpers. Public-network, external-corpus,
local-photos and physical-equipment distinguish special standalone runs.
Opt-in reports can have additional prerequisites (for example Git for the
experimental QR benchmark reports). A missing optional resource label does **not** prove a suite can run without it;
initial labels are a conservative file-level map based on structure and selected
source review. Validate requirements in actual execution before using labels
to select or provision runners. Existing CI runner topology is unchanged; execution selectors live in the shared [selection plan](../tests/selection.json).

Use the developer runner to discover and execute matching automated suites.
Filters combine with AND; the list is file-level, not individual assertions.
Manual, scheduled, and physical standalone checks are never executed by a filter.

```sh
make list-tests FEATURE=ocr LEVEL=acceptance
make test FEATURE=ocr LEVEL=acceptance
make test RESOURCE=ocr-model
```

For a read-only discovery example from the root:

```sh
node --input-type=module -e 'import fs from "node:fs"; const i=JSON.parse(fs.readFileSync("tests/inventory.json","utf8")); console.log(Object.entries(i.classifications).filter(([,c])=>c.features.includes("ocr") && c.levels.includes("acceptance")).map(([p])=>p).join("\n"))'
```

The [regression lab](REGRESSION_LAB.md) remains the source for named failure
scenarios, fixture provenance, and expected outcomes. The shared selection plan defines named CI partitions and the focused local profiles. Feature-based local selection reads the inventory directly.

## Maintain the inventory

When adding, moving, or deleting a test, update its corresponding entry in
`tests/inventory.json` in the same PR. Keep each runner group sorted and add/remove/update the corresponding
classification. Run:

```sh
make test-inventory
# Or, without Make:
node --test tools/ci/test_inventory.test.mjs
```

No npm installation, browser, OCR model, or network access is needed for this
check; it needs Node and a Git checkout. The validator uses tracked and
nonignored untracked files, excludes removed paths, and fails on missing,
duplicated, stale, misclassified or unexplained test entries. CI runs it in
the existing frontend-build job; no runner or production behavior changes.

The convention is `*.test.*` or `*.spec.*` (JS/TS variants), with frontend
suites assigned to Vitest and other conventional JS suites to Node test;
`test_*.py` under tests uses pytest and tooling Python tests use unittest.
Outside those conventions, explicitly list standalone checks or update the
discovery contract when introducing a new test runner or naming convention.
The retired v1 Node substitution templates have been removed; the current
non-suite exception list is empty. A repository check rejects literal tracked
references to their retired filenames.

Do not put private documents, photos, secrets, test transcripts or keys into
the inventory. Add only repository-relative source paths and non-sensitive
descriptions. Keep generated results in gitignored artifact locations.
Physical tests, current deployment checks, and independent original-pixel
OCR evidence retain their distinct meanings; see [AGENTS.md](../AGENTS.md).

## Browser test modules

The former broad deployment and photo-verification suites are separated by
responsibility. Existing test class/function names, parametrizations, fixture
implementations and assertions are retained. The 55 browser cases previously
collected from these two files remain assigned to the same five CI jobs.

| Module | Responsibility |
| --- | --- |
| `test_pdf_sealing.py` | PDF sealing, extraction, multipart records and resealing |
| `test_key_management.py` | Keys, import and signature verification |
| `test_qr_image_uploads.py` | Rendered QR recovery |
| `test_personal_keys.py` | Save a verified key, reopen the signed PDF offline, recheck with consent and forget |
| `test_smart_health_card.py` | Real QR pixels, signed card files and PDFs, withheld patient data and disposable issuer verification |
| `test_camera_scanning.py` | Frame capture and continuous collection |
| `test_qred_deployment.py` | Static deployment endpoint checks |
| `test_photo_ocr_accuracy.py` | Quarter-turn landscape forms, curled forms and numeric OCR accuracy |
| `test_photo_offline.py` | Offline photo input and missing OCR resources |
| `test_photo_review_workflow.py` | Guided review, privacy and navigation |
| `test_photo_printed_documents.py` | Freshly sealed document photo acceptance |

Shared test support lives in `tests/deployment_helpers.py` and
`tests/photo_verification_helpers.py`. Import fixture functions explicitly
from support modules rather than importing other test modules. Keep fixtures
fictional; none of these synthetic image cases constitutes a physical trial.

## Shared fixture support

See the [fixture catalog and policy](../tests/fixtures/README.md) for all
fixture families and generation entry points. Browser tests use shared fixture
paths, demonstration identity, PDF/photo generation and OCR evidence helpers
rather than imports from other test modules. The repository guard verifies
that every fixture family is cataloged and rejects cross-test Python imports.
Frozen source PDF/image inputs and their expected data are not changed by this
organization.

## Mandatory regression versus opt-in measurement

The three former `*.experiment.test.js` optical suites now use
`*.regression.test.js` names. All 15 cases remain in ordinary CI, including
wrong-key rejection, input preservation, checkpoint/stage assertions and the
stronger-ECC negative controls. Normal runs do not time these cases for reports,
invoke Git for reporting, write benchmark PDFs/JSON or print the benchmark
records. Ordinary assertion diagnostics remain.

Run `make benchmark` to list the opt-in profiles, or use
`make benchmark BENCHMARK=black-bar-height` (also `adaptive-dispatch`,
`stronger-watermark-ecc`, or `all`). The shared selection plan points each
profile to its mandatory regression file, so the benchmark cannot bypass its
assertions. Measurements run serially with one worker, in a fresh gitignored
directory. The summary requires both a successful test exit and a complete
report. These are synthetic single-run observations, not physical measurements
or statistical speed claims. Historical direct report environment variables
remain supported, and historic experiment reports are not rewritten.

## Automated discovery and classification checks

The file inventory and the execution plan are validated together. CI and local
commands run the same inventoried Node/Python repository checks; a new
registered guard no longer needs its own workflow line. The Python runner
rejects empty unittest discovery. The browser guard compares the actual pytest
collection with the inventoried browser files before requiring exactly-once
assignment of every parameterized test ID.

The source-resource guard checks direct signals in Vitest and browser tests:
explicit jsdom/happy-dom environments, native canvas imports, direct Poppler
commands, explicit Tesseract worker creation, and PDF raster calls. Missing
labels fail validation. These positive source checks are not a complete
dependency graph: an imported helper may require additional resources, and
feature/level labels still require human review. The validator also rejects
acceptance/integration naming mismatches, missing performance feature tags,
and automated suites that require resources reserved for standalone checks
(private photos, external corpora, live public-network or physical equipment).

The selection guard validates full inventoried paths, rejects ambiguous
Vitest path filters, stale profile references and unsupported weakening
flags, and retains the single-worker OCR profile. The watermark name filters
are disjoint even when a future title combines their markers. Browser
collection uses pytest itself; Vitest coverage is checked at the file/selector
boundary rather than by a second expensive execution. The regression lab
also cross-checks its target files and fixture families against both catalogs.
No validator proves physical acceptance or semantic completeness of product
assertions.

# Agent instructions for QRed

Scope: entire repository. Read this file before making code changes. More specific instructions may live next to a subsystem, but must not override the privacy or authenticity rules below.

## What QRed promises

QRed seals PDF page evidence in signed QR payloads so a recipient can check a saved PDF or photographed paper **locally**, including offline once required assets are cached. This is an experimental format/reference app, not a standards-certified product; the license is source-available and noncommercial. Never describe signature validity as a guarantee that visible photographed text matches, or a key ID as proof of issuer identity.

## Source-of-truth order

1. Current implementation and end-to-end acceptance tests; reproduce disagreements instead of assuming either is right.
2. Format and security contracts linked in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), especially [compact record format](docs/COMPACT_SEALS_V3.md), [document bundles](docs/DOCUMENT_BUNDLES_V5.md), [page evidence](docs/PAGE_REFERENCES.md), and [OCR acceptance](docs/SEALING_OCR_ACCEPTANCE.md).
3. [README](README.md) for orientation, [user guide](docs/USER_GUIDE.md) for tasks and [development quick start](docs/QUICK_START.md) for local setup.

`SPECIFICATION.md`, `TECHNICAL_SPECIFICATION.md` and `REQUIREMENTS.md` are current **indexes**, not independent normative drafts. [Business requirements](BUSINESS_REQUIREMENTS.md) are the product contract; [documentation map](docs/README.md) distinguishes current and historical references, including `KANBAN.md`. Do not resurrect retired hidden QR padding or assume obsolete items are still missing.

## Architecture map

- Frontend and verifier UI: `frontend/src/App.jsx`, `QrScanner.jsx`, `SealVerification.jsx`.
- Document sealing: `frontend/src/pdfClientSeal.js`, `frontend/src/pdf/`.
- Signed records, keys and collection: `frontend/src/sealFormat.js`, `sealCollection.js`, `qredSealer.js`, `qredVerifier.js`.
- Pixel recovery and camera lifecycle: `frontend/src/qr/`.
- OCR and review: `frontend/src/pdf/sourceOcr.js`, `frontend/src/verifier/`, `frontend/src/ocrBaseline*.js`.
- Optional account attestation Worker: `frontend/worker/`; never upload document bodies.
- Browser/E2E tests: `tests/`; frontend unit/acceptance tests: `frontend/src/**/*.test.*`; fictional fixtures: `tests/fixtures/`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for boundary details. The [test inventory](tests/inventory.json) lists automated suites by runner, classifies them by feature, level and known resources, and separately records standalone checks. Update it whenever tests or their resource needs change; run `make test-inventory` and the affected shared selection commands (see [inventory guide](docs/TEST_INVENTORY.md)).

## Non-negotiable engineering invariants

1. **Recognize source pixels independently.** Never feed signed text, a guessed expected digit, or an OCR answer key into Tesseract as a hint. After an independent pass, authenticated sealing-time OCR may resolve repeatable uncertainty; changed text must still produce a localized finding.
2. **Prove authenticity and visual agreement separately.** Signature/collection validation checks origin and completeness of the signed reference. Exact-byte PDF receipt verification is a separate shortcut, not a blanket substitute for OCR on altered or photographed pages. Missing keys must not be reported as authenticated.
3. **Do not leak document content.** Keep PDFs, screenshots, OCR text, camera images and private keys on-device. Diagnostics must default to allowlisted stage/timing/status metadata only; no network telemetry, raw exception text, arbitrary device IDs, key files, or persistent camera identifiers. Account attestation sends commitments, not pages.
4. **Bound resources.** Preserve byte/decompression limits, scanner deadlines, camera release on teardown, offline reuse, and the fallback from pale watermarks to readable conventional seals.
5. **No silent test weakening.** Missing fixtures/dependencies should fail; do not skip or bless a failing regression, inject fake recognition/decoded seals into integration tests, or replace original-pixel acceptance with a mock. Use fictional data and disposable test keys.
6. **License and compatibility.** Avoid claiming 'open source' for the current noncommercial reference implementation. Keep new QR payloads ordinary byte messages; watermark geometry is a separate, experimental concern.

## Documentation maintenance

Keep the [documentation inventory](docs/inventory.json) and [requirements traceability](docs/requirements-traceability.json) current. Update applicable product requirements, protocol/security contracts, and user guidance in the same PR as behavior changes. Run `make check-docs`. The guard checks structure and references, not semantic accuracy or actual passing outcomes. Preserve historical reports and stable file paths.

### Editorial guidelines

- Give each explanation one home. Use the [documentation map](docs/README.md) to choose it. Keep the README short. Link to the exact section for exceptions, format limits and rationale.
- Start a procedure with the reader's goal and prerequisites. Use direct verbs, one action per step where practical and the exact visible control names. Give the expected result and a recovery step when failure is likely.
- Use one term for each concept. Distinguish a valid signature, a recognized issuer, current authorization and agreement with the visible document. Say what remains unknown and what the reader can check next.
- Repeat short warnings **before** consequential choices, especially file selection, key export, online lookup, printing and offline use. Keep public disclosures understandable on their own. Never hide a required precaution behind a link.
- Use a table for choices or result meanings. Keep protocol fields, algorithms, bounds, commands and test conditions exact. Shorten the explanation without losing a requirement or exception.
- After moving text, follow incoming links, including fragments, and check labels against the app. Preserve published paths, anchors and BR identifiers. Review each affected workflow from its entry point.

## How to make a change

1. Identify the entry point and downstream consumer; inspect linked tests, format contracts, and existing regressions.
2. Reproduce the problem with a fictional fixture or a privacy-safe local example. For a handoff defect, write a negative control that fails when that handoff is disconnected; see [scanner integration coverage](docs/SCANNER_INTEGRATION_COVERAGE.md).
   Whenever a comment warns against a particular failure, there must be an executable test that would fail if that warning were disregarded, and the comment belongs with the test, not with the production code. Locate an existing assertion or add a focused positive/negative regression in the existing suite; move the warning and its rationale beside that assertion. Do not duplicate the warning in production code. Ordinary implementation explanations and format/API documentation may remain there. For high-risk rules, demonstrate that the test fails under the prohibited behavior (a temporary mutation or independent invalid input) and passes with the intended implementation; restore all temporary changes before committing. If automation is impractical, record the specific untested risk and required manual evidence as an outstanding coverage gap; do not delete an uncovered warning or claim it is enforced. Do not add redundant tests merely to match comments.
3. Make the smallest coherent change. Preserve the original page pixels and the signed records. Add focused tests for unchanged and deliberately altered documents when changing OCR, watermark extraction, exact-file verification, or review.
4. Run lint/unit tests plus affected acceptance and browser paths. Use [docs/QUICK_START.md](docs/QUICK_START.md) and `.github/workflows/ci.yml` for current commands; do not assume a green isolated helper test proves a print-to-camera workflow.
5. Before opening or merging a PR: summarize expected behavior, evidence, negative controls, privacy/security implications, outstanding limitations, and CI status. Do not merge with failing relevant required checks.

## Mandatory distinctions in reports

- Rendered synthetic pixels vs. recorded **physical** print/camera photos.
- Payload optical recovery vs. authenticated signed records vs. final OCR/visual comparison.
- Signed reference text vs. untrusted newly recognized text.
- Source code merged vs. deployed website and previously cached offline copies.
- Actual completed tests vs. tests merely planned or submitted to CI.

When uncertain about any of these, say so explicitly rather than inventing a result.

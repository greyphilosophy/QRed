# Agent instructions for QRed

Applies repository-wide. Read before editing. Subsystem instructions cannot override privacy or authenticity rules.

## What QRed promises

QRed signs PDF page evidence in QR seals. Recipients check PDFs and photographed paper locally, including offline with cached resources and trust keys.

This experimental reference app is source-available under a noncommercial license. Never claim product certification or open-source licensing.

## Source-of-truth order

[Business requirements](BUSINESS_REQUIREMENTS.md) define the product contract.

1. Compare the implementation with end-to-end acceptance tests. Reproduce disagreements.
2. Follow the [protocol and security contracts](docs/ARCHITECTURE.md#current-protocol-contracts), especially [compact seals](docs/COMPACT_SEALS_V3.md), [bundles](docs/DOCUMENT_BUNDLES_V5.md), [page evidence](docs/PAGE_REFERENCES.md) and [OCR acceptance](docs/SEALING_OCR_ACCEPTANCE.md).
3. Use the [README](README.md) for orientation, [user guide](docs/USER_GUIDE.md) for workflows and [quick start](docs/QUICK_START.md) for setup.

`SPECIFICATION.md`, `TECHNICAL_SPECIFICATION.md` and `REQUIREMENTS.md` are indexes. Use the [documentation map](docs/README.md) to distinguish current requirements from historical work in `KANBAN.md`.

## Architecture map

[Workflow paths](docs/ARCHITECTURE.md#core-workflows) are relative to `frontend/src/`.

| Area | Entry points |
| --- | --- |
| Verification UI | `App.jsx`, `QrScanner.jsx`, `SealVerification.jsx` |
| Sealing | `pdfClientSeal.js`, `pdf/` |
| Records, keys and collection | `sealFormat.js`, `sealCollection.js`, `qredSealer.js`, `qredVerifier.js` |
| Camera, pixel recovery, OCR and review | `qr/`, `pdf/sourceOcr.js`, `ocrBaseline*.js`, `verifier/` |

The optional account Worker lives in `frontend/worker/`. Browser tests use `tests/` and fictional data in `tests/fixtures/`. Frontend unit and acceptance tests use `frontend/src/**/*.test.*`.

## How to make a change

### Non-negotiable engineering invariants

- **Privacy.** Keep PDFs, screenshots, camera images, OCR text and private keys on-device. Account sign-in can send page commitments before provider selection. Never upload pages. Limit diagnostics to allowlisted stage, timing and status metadata. Exclude network telemetry, raw exception text, arbitrary device IDs, key files and persistent camera identifiers.
- **Authenticity.** Separate signature validity and collection completeness from visual agreement. A key ID alone cannot establish issuer identity. Never report authentication without a key. The exact PDF receipt shortcut cannot replace OCR on altered PDFs or photographed pages.
- **OCR.** Preserve original pixels and signed records. Never give Tesseract signed text, expected digits or answer keys as hints. Use authenticated sealing-time OCR only to resolve repeatable uncertainty after independent recognition. Report where text changed.
- **Compatibility.** Preserve supported seal formats. Use ordinary QR byte messages. Keep experimental watermark geometry separate. Never restore retired hidden QR padding.
- **Resources.** Preserve byte and decompression limits, scanner deadlines, camera release on teardown, offline reuse and fallback from pale watermarks to readable conventional seals.

### Development

- Use fictional data and disposable keys. Reproduce defects locally. For [handoff defects](docs/SCANNER_INTEGRATION_COVERAGE.md), show the test fails when you disconnect the handoff.
- Follow the [testing requirements](docs/ARCHITECTURE.md#testing-boundaries). For OCR, watermark extraction, exact PDF verification or review, test unchanged and deliberately altered documents through the affected workflow.
- Run [CI lint and unit tests](.github/workflows/ci.yml) plus affected acceptance and browser workflows for code changes.
- When tests or their resource needs change, update the [test inventory](tests/inventory.json). Run `make test-inventory` and the [affected selections](docs/TEST_INVENTORY.md).

### Refactoring

- Trace callers and consumers before consolidating duplicate logic, simplifying abstractions or deleting dead code. Preserve supported workflows.
- Flag features that may have outlived their purpose. Explain the impact and get the user’s decision before removing a feature unless already authorized.

### Review

- **Every failure warning in a code comment needs an executable test.** Reuse an assertion that fails if the warning is ignored, or add a focused regression to the existing suite. Move the warning and rationale beside that assertion. Implementation notes and API or format documentation may stay in production.
- For high-risk warnings, demonstrate failure with a temporary mutation or independent invalid input, then confirm the intended behavior passes. Revert mutations before committing.
- If automation is impractical, keep the warning. Document the untested risk and required manual evidence. Never claim coverage.
- Never skip or weaken a failing regression. Fail on missing fixtures or dependencies. Never inject recognition results or decoded seals into integration tests or replace original-pixel acceptance tests with mocks.
- Before opening or merging a PR, summarize expected behavior, evidence, negative controls, privacy and security implications, remaining limitations and CI status. Do not merge with failing required checks.

### Mandatory distinctions in reports

Report each result separately and state what remains uncertain.

| Evidence | Distinguish |
| --- | --- |
| Images | Synthetic renders, physical print and camera captures |
| Checks | Optical recovery, authentication, visual comparison |
| Text | Signed reference, newly recognized untrusted text |
| Release | Merged code, deployed site, cached copies |
| Tests | Completed, queued, planned |

## Documentation maintenance

Update affected requirements, security and protocol contracts, and user guidance in the same PR as behavior changes. Maintain the [documentation inventory](docs/inventory.json) and [requirements traceability](docs/requirements-traceability.json). Run `make check-docs` for structure and references. Verify accuracy and test outcomes separately.

### Editorial guidelines

- Explain each concept once. Keep the README short. Link directly to exceptions, limits and rationale.
- Lead with goals and prerequisites. Use direct verbs, exact labels and one action per step where practical. Include expected results and recovery steps.
- Distinguish signature validity, issuer recognition, current authorization and visual agreement. Use consistent terms. Explain unknowns and next steps.
- Repeat essential precautions before file selection, key export, online lookup, printing and offline use. Public disclosures must stand alone.
- Use tables for choices and result meanings. Preserve requirements, protocol fields, algorithms, bounds, commands and test conditions.
- Preserve historical reports, paths, anchors and BR identifiers. After moving text, follow incoming links including fragments. Check labels and workflows from their entry points.

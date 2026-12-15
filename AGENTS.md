# Agent instructions for QRed

Read this file before editing. These rules apply to the entire repository.
Subsystem instructions cannot override the privacy or authenticity rules.

## What QRed promises

QRed embeds signed evidence for PDF pages in QR seals. Recipients check PDFs
and photographed pages on their device. Offline checks require cached resources
and trust keys.

QRed is an experimental, source-available reference app with a noncommercial
license. Never claim product certification or open-source licensing.

## Source-of-truth order

[Business requirements](BUSINESS_REQUIREMENTS.md) define the product contract.

1. Compare the implementation with the end-to-end acceptance tests. If they disagree, reproduce the difference.
2. Follow the [protocol and security contracts](docs/ARCHITECTURE.md#current-protocol-contracts), especially [compact seals](docs/COMPACT_SEALS_V3.md), [bundles](docs/DOCUMENT_BUNDLES_V5.md), [page evidence](docs/PAGE_REFERENCES.md) and [OCR acceptance](docs/SEALING_OCR_ACCEPTANCE.md).
3. Use the [README](README.md) for an overview, the [user guide](docs/USER_GUIDE.md) for workflows and the [quick start](docs/QUICK_START.md) for setup.

`SPECIFICATION.md`, `TECHNICAL_SPECIFICATION.md` and `REQUIREMENTS.md` are indexes.
Use the [documentation map](docs/README.md) to distinguish current requirements
from historical work in `KANBAN.md`.

## Architecture map

[Workflow paths](docs/ARCHITECTURE.md#core-workflows) are relative to `frontend/src/`.

| Area | Entry points |
| --- | --- |
| Verification UI | `App.jsx`, `QrScanner.jsx`, `SealVerification.jsx` |
| Sealing | `pdfClientSeal.js`, `pdf/` |
| Records, keys and collection | `sealFormat.js`, `sealCollection.js`, `qredSealer.js`, `qredVerifier.js` |
| Camera, pixel recovery, OCR and review | `qr/`, `pdf/sourceOcr.js`, `ocrBaseline*.js`, `verifier/` |

The optional account Worker is in `frontend/worker/`. Browser tests are in
`tests/` and use fictional data from `tests/fixtures/`. Frontend unit and
acceptance tests use `frontend/src/**/*.test.*`.

## How to make a change

### Non-negotiable engineering invariants

#### Privacy

- Keep PDFs, screenshots, camera images, OCR text and private keys on the device.
- Never upload pages. Account sign-in can send page commitments before provider selection.
- Limit diagnostics to allowlisted stage, timing and status metadata.
- Exclude network telemetry, raw exception text, arbitrary device IDs, key files and persistent camera identifiers.

#### Authenticity

- Check signature validity and collection completeness separately from visual agreement.
- A key ID alone cannot establish issuer identity.
- Never report authentication without a verification key.
- For altered PDFs and photographed pages, never use the exact PDF receipt check to skip OCR.

#### Optical character recognition (OCR)

- Preserve the original pixels and signed records.
- Never give Tesseract signed text, expected digits or answer keys as hints.
- Run OCR independently first. Use authenticated OCR from sealing only to resolve uncertainty that recurs in the same reading.
- Report where the text changed.

#### Compatibility and resources

- Preserve supported seal formats.
- Use ordinary QR byte messages. Keep experimental watermark geometry separate from the message format.
- Never restore support for the retired post-terminator QR padding format.
- Preserve byte limits, decompression limits and scanner deadlines.
- Release the camera on teardown.
- Preserve offline reuse. Keep the fallback from pale watermarks to readable conventional seals.

### Development

Use fictional data and disposable keys. Reproduce defects locally.
Follow the [testing requirements](docs/ARCHITECTURE.md#testing-boundaries).

| Change | Required checks |
| --- | --- |
| Any code change | Run [CI lint and unit tests](.github/workflows/ci.yml) and the affected acceptance tests and browser workflows. |
| [Handoff defect](docs/SCANNER_INTEGRATION_COVERAGE.md) | Show that the test fails when you disconnect the handoff. |
| OCR, watermark extraction, exact PDF verification or document review | Test the affected workflow with unchanged and deliberately altered documents. |
| Tests or their resource needs | Update the [test inventory](tests/inventory.json). Run `make test-inventory` and the [affected selections](docs/TEST_INVENTORY.md). |

### Refactoring

- Preserve supported workflows.
- Before combining duplicate logic, simplifying abstractions or deleting dead code, trace the callers and consumers.
- Flag features that may have outlived their purpose. Explain the impact of removal.
- If the user has not already authorized removal, get their decision before removing the feature.

### Review

#### Failure warnings in code comments

Every failure warning needs an executable regression test.

1. Identify the failure described in the comment.
2. Look for an assertion that fails if the warning is ignored. Reuse it if it exists.
3. If no such assertion exists, add a focused regression test to the existing suite.
4. For high-risk warnings, demonstrate failure and recovery.
   - Use a temporary mutation or an independent invalid input to make the test fail.
   - Revert any mutation before committing.
   - Confirm that the test passes with the intended behavior.
5. Move the warning and its rationale beside the assertion that detects the failure.

**If automation is impractical**, keep the warning in place. Record the
untested risk and the manual evidence needed. Never claim coverage for that risk.

Implementation notes and API or format documentation may stay in production code.

#### Test integrity

- Never skip or weaken a failing regression test.
- If a fixture or dependency is missing, fail the test.
- Never inject recognition results or decoded seals into integration tests.
- Never replace acceptance tests that use original pixels with mocks.

#### Pull requests

Before opening or merging a PR, summarize the expected behavior, evidence
and negative controls. Include privacy and security implications, remaining
limitations and CI status.

Do not merge while a required check is failing.

### Mandatory distinctions in reports

Report each result separately. State what remains uncertain.

| Evidence | Distinguish |
| --- | --- |
| Images | Synthetic renders, physical print and camera captures |
| Checks | Optical recovery, authentication, visual comparison |
| Text | Signed reference, newly recognized untrusted text |
| Release | Merged code, deployed site, cached copies |
| Tests | Completed, queued, planned |

## Documentation maintenance

If behavior changes, update the affected requirements, security and protocol
contracts, and user guidance in the same PR.

- Keep the [documentation inventory](docs/inventory.json) and [requirements traceability](docs/requirements-traceability.json) current.
- Run `make check-docs` to check structure and references.
- Verify technical accuracy and test outcomes separately.

### Editorial guidelines

- Explain each concept once. Keep the README short. Link directly to exceptions, limits and rationale.
- Start procedures with the goal and prerequisites. Include expected results and recovery steps.
- Use direct verbs and exact control labels. Where practical, give one action per step.
- Use consistent terms. Distinguish signature validity, issuer recognition, current authorization and visual agreement. Explain what remains unknown and what the user can do next.
- Repeat essential precautions before file selection, key export, online lookup, printing and offline use. Make each public disclosure understandable on its own.
- Use tables for choices and result meanings. Preserve requirements, protocol fields, algorithms, bounds, commands and test conditions.
- Preserve historical reports, paths, anchors and BR identifiers.
- After moving text, follow incoming links and check their fragments. Check labels and workflows from their entry points.

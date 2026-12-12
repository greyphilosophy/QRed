# QRed documentation map

The implementation and reproducible acceptance tests establish actual behavior.
[Business requirements](../BUSINESS_REQUIREMENTS.md) establish product expectations.
The [technical specification](../TECHNICAL_SPECIFICATION.md) indexes protocol
contracts. Investigate disagreements instead of silently changing wire formats
or weakening tests.

[Documentation inventory](inventory.json) classifies all Markdown documents.
[Requirements traceability](requirements-traceability.json) maps stable BR
identifiers to representative existing automated suites and separate manual
checks. Neither catalog claims test execution, complete coverage or physical reliability.

## Maintenance

Keep a single authoritative contract per subject. Update requirements, user
guidance, protocol/security contracts and traceability with behavior changes.
Existing paths are preserved: historical reports are grouped here by status,
not rewritten as current guidance. Run `make check-docs` to check inventory
completeness, maintained local link paths, Make targets, requirement IDs and
test references. It does not verify anchor fragments, remote URLs, semantic
accuracy or actual test outcomes.

## Catalog

### Index

- [REQUIREMENTS.md](../REQUIREMENTS.md) — Stable requirements index
- [SPECIFICATION.md](../SPECIFICATION.md) — Stable protocol index
- [TECHNICAL_SPECIFICATION.md](../TECHNICAL_SPECIFICATION.md) — Stable technical index
- [docs/README.md](README.md) — Documentation map and maintenance policy

### Product

- [BUSINESS_REQUIREMENTS.md](../BUSINESS_REQUIREMENTS.md) — Authoritative product requirements
- [README.md](../README.md) — Product overview and entry point
- [docs/BDD_DEMO_SCENARIOS.md](BDD_DEMO_SCENARIOS.md) — bdd demo scenarios
- [docs/BUSINESS_RULES.md](BUSINESS_RULES.md) — business rules
- [docs/USER_GUIDE.md](USER_GUIDE.md) — User workflows
- [requirements/qr-photo-analyzer.md](../requirements/qr-photo-analyzer.md) — qr photo analyzer

### Architecture

- [docs/ARCHITECTURE.md](ARCHITECTURE.md) — architecture
- [docs/NAPHSIS.md](NAPHSIS.md) — Digital Issuance Framework compatibility and operational gaps

### Protocol

- [docs/COMPACT_SEALS_V3.md](COMPACT_SEALS_V3.md) — Compact local seals v3, v6 and v7
- [docs/DOCUMENT_BUNDLES_V5.md](DOCUMENT_BUNDLES_V5.md) — document bundles v5
- [docs/FINAL_PDF_RECEIPTS.md](FINAL_PDF_RECEIPTS.md) — final pdf receipts
- [docs/GZIP_SEALS.md](GZIP_SEALS.md) — gzip seals
- [docs/PAGE_REFERENCES.md](PAGE_REFERENCES.md) — page references
- [docs/SCAN_PHOTO_METADATA.md](SCAN_PHOTO_METADATA.md) — scan photo metadata
- [docs/TRUSTED_ISSUERS.md](TRUSTED_ISSUERS.md) — Signed issuer registry protocol and threat model
- [docs/WATERMARK_DECODING.md](WATERMARK_DECODING.md) — watermark decoding
- [docs/WATERMARK_READABILITY_REQUIREMENTS.md](WATERMARK_READABILITY_REQUIREMENTS.md) — watermark readability requirements

### Security

- [docs/ACCOUNT_ATTESTATION.md](ACCOUNT_ATTESTATION.md) — account attestation
- [docs/EXTERNAL_KEYS.md](EXTERNAL_KEYS.md) — Optional public key lookup, trust limits and provider integration
- [docs/GOOGLE_ATTESTATION.md](GOOGLE_ATTESTATION.md) — google attestation
- [docs/LICENSING_AND_COMPATIBILITY.md](LICENSING_AND_COMPATIBILITY.md) — licensing and compatibility
- [docs/REGISTRY_ADMIN.md](REGISTRY_ADMIN.md) — Registry administration, deployment and key recovery

### Development

- [.github/pull_request_template.md](../.github/pull_request_template.md) — pull request template
- [AGENTS.md](../AGENTS.md) — Agent engineering invariants
- [docs/CI_SHARDING.md](CI_SHARDING.md) — ci sharding
- [docs/DEPLOYMENT.md](DEPLOYMENT.md) — Hosting and production deployment
- [docs/DEVELOPMENT.md](DEVELOPMENT.md) — development
- [docs/LIVE_DEPLOYMENT_CHECKS.md](LIVE_DEPLOYMENT_CHECKS.md) — live deployment checks
- [docs/PHOTO_SCAN_BUDGET.md](PHOTO_SCAN_BUDGET.md) — photo scan budget
- [docs/PHYSICAL_PRINT_BENCHMARK.md](PHYSICAL_PRINT_BENCHMARK.md) — physical print benchmark
- [docs/QUICK_START.md](QUICK_START.md) — quick start
- [docs/REGRESSION_LAB.md](REGRESSION_LAB.md) — regression lab
- [docs/SCANNER_ACCEPTANCE.md](SCANNER_ACCEPTANCE.md) — scanner acceptance
- [docs/SCANNER_INTEGRATION_COVERAGE.md](SCANNER_INTEGRATION_COVERAGE.md) — scanner integration coverage
- [docs/SEALING_OCR_ACCEPTANCE.md](SEALING_OCR_ACCEPTANCE.md) — sealing ocr acceptance
- [docs/TEST_INVENTORY.md](TEST_INVENTORY.md) — test inventory

### Decisions

- [docs/decisions/0001-qr-and-ocr-contracts.md](decisions/0001-qr-and-ocr-contracts.md) — 0001 qr and ocr contracts

### Experiments

- [docs/experiments/adaptive-dispatch.md](experiments/adaptive-dispatch.md) — adaptive dispatch
- [docs/experiments/black-bar-height.md](experiments/black-bar-height.md) — black bar height
- [docs/experiments/stronger-watermark-ecc.md](experiments/stronger-watermark-ecc.md) — stronger watermark ecc
- [frontend/scripts/ocrCropRegression/RESULTS.md](../frontend/scripts/ocrCropRegression/RESULTS.md) — results
- [frontend/scripts/verificationImprovements/RESULTS.md](../frontend/scripts/verificationImprovements/RESULTS.md) — results

### Archive

- [KANBAN.md](../KANBAN.md) — Historical mobile backlog
- [docs/CI_BALANCING.md](CI_BALANCING.md) — ci balancing
- [docs/OCR_CI_PROFILING.md](OCR_CI_PROFILING.md) — ocr ci profiling
- [docs/OPTICAL_SCAN_PROFILING.md](OPTICAL_SCAN_PROFILING.md) — optical scan profiling
- [docs/PLAN_MOBILE_OPTIMIZATION.md](PLAN_MOBILE_OPTIMIZATION.md) — plan mobile optimization
- [docs/SIGNED_SEALS_V2.md](SIGNED_SEALS_V2.md) — signed seals v2
- [docs/plans/2026-06-26-qred-plaintext-first.md](plans/2026-06-26-qred-plaintext-first.md) — 2026 06 26 qred plaintext first

### Support

- [frontend/patches/README.md](../frontend/patches/README.md) — readme — frontend/patches
- [frontend/scripts/ocrCropRegression/README.md](../frontend/scripts/ocrCropRegression/README.md) — readme — frontend/scripts/ocrCropRegression
- [frontend/scripts/verificationImprovements/README.md](../frontend/scripts/verificationImprovements/README.md) — readme — frontend/scripts/verificationImprovements
- [frontend/scripts/verificationImprovements/browserSmoke.md](../frontend/scripts/verificationImprovements/browserSmoke.md) — browsersmoke — frontend/scripts/verificationImprovements
- [frontend/src/assets/README.md](../frontend/src/assets/README.md) — readme — frontend/src/assets
- [frontend/src/verifier/inkDiscovery.md](../frontend/src/verifier/inkDiscovery.md) — inkdiscovery — frontend/src/verifier
- [tests/fixtures/README.md](../tests/fixtures/README.md) — readme — tests/fixtures
- [tests/fixtures/adaptive-watermark/README.md](../tests/fixtures/adaptive-watermark/README.md) — readme — tests/fixtures/adaptive-watermark
- [tests/fixtures/black-banner/README.md](../tests/fixtures/black-banner/README.md) — readme — tests/fixtures/black-banner
- [tests/fixtures/compact-qr/README.md](../tests/fixtures/compact-qr/README.md) — readme — tests/fixtures/compact-qr
- [tests/fixtures/content-aware-watermark/README.md](../tests/fixtures/content-aware-watermark/README.md) — readme — tests/fixtures/content-aware-watermark
- [tests/fixtures/iso-mdoc/README.md](../tests/fixtures/iso-mdoc/README.md) — Provenance and validity window of the ISO mdoc interoperability vector
- [tests/fixtures/ocr-empty-crop/README.md](../tests/fixtures/ocr-empty-crop/README.md) — readme — tests/fixtures/ocr-empty-crop
- [tests/fixtures/ocr-reading-order/README.md](../tests/fixtures/ocr-reading-order/README.md) — readme — tests/fixtures/ocr-reading-order
- [tests/fixtures/qr-scans/README.md](../tests/fixtures/qr-scans/README.md) — readme — tests/fixtures/qr-scans
- [tests/fixtures/sealing-ocr-browser/README.md](../tests/fixtures/sealing-ocr-browser/README.md) — readme — tests/fixtures/sealing-ocr-browser
- [tests/fixtures/verification-browser/README.md](../tests/fixtures/verification-browser/README.md) — readme — tests/fixtures/verification-browser
- [tests/fixtures/watermark-ecc/README.md](../tests/fixtures/watermark-ecc/README.md) — readme — tests/fixtures/watermark-ecc
- [tests/fixtures/workshop/README.md](../tests/fixtures/workshop/README.md) — readme — tests/fixtures/workshop

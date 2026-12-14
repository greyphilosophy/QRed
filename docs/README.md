# QRed documentation map

| I want to… | Start here |
| --- | --- |
| Check or seal a document | [User guide](USER_GUIDE.md) · [Offline setup](USER_GUIDE.md#offline-and-cleanup) |
| Understand a signer or issuer result | [Trust sources](USER_GUIDE.md#trust-sources) · [W3C issuer results](USER_GUIDE.md#read-the-issuer-result) |
| Decide what QRed may send or store | [Privacy](https://qred.org/privacy) · [Security and data flows](https://qred.org/security) |
| Set up or operate a deployment | [Deployment](DEPLOYMENT.md) · [Account setup](ACCOUNT_ATTESTATION.md) · [Registry administration](REGISTRY_ADMIN.md) |
| Assess cryptographic module readiness | [FIPS 140-3 Level 1 engineering assessment](FIPS_READINESS.md) |
| Set product expectations or find test evidence | [Business requirements](../BUSINESS_REQUIREMENTS.md) · [Traceability](requirements-traceability.json) |
| Implement a compatible reader | [Protocol index](../TECHNICAL_SPECIFICATION.md) · [Architecture](ARCHITECTURE.md) |
| Run or change QRed | [Development quick start](QUICK_START.md) · [Contributor instructions](../AGENTS.md) |

## Maintenance

Use the [editorial guidelines](../AGENTS.md#editorial-guidelines) when changing documentation.
Resolve discrepancies against the implementation and acceptance tests. Keep the
[document inventory](inventory.json) and test references current. References alone
do not establish test results, complete coverage or physical reliability.

Run `make check-docs` to check paths, inventory, Make targets, requirement IDs
and test references. Check section links, external URLs and technical accuracy
separately. Historical reports describe earlier work.

## Catalog

### Index

- [REQUIREMENTS.md](../REQUIREMENTS.md) — Stable requirements index
- [SPECIFICATION.md](../SPECIFICATION.md) — Stable protocol index
- [TECHNICAL_SPECIFICATION.md](../TECHNICAL_SPECIFICATION.md) — Stable technical index
- [docs/README.md](README.md) — Task index and documentation catalog

### Product

- [BUSINESS_REQUIREMENTS.md](../BUSINESS_REQUIREMENTS.md) — Product requirements and stable BR identifiers
- [README.md](../README.md) — Product overview and quick start
- [docs/BDD_DEMO_SCENARIOS.md](BDD_DEMO_SCENARIOS.md) — bdd demo scenarios
- [docs/BUSINESS_RULES.md](BUSINESS_RULES.md) — Operational decisions, layout rules and verification outcomes
- [docs/USER_GUIDE.md](USER_GUIDE.md) — Sealing, verification, trust sources and offline use
- [requirements/qr-photo-analyzer.md](../requirements/qr-photo-analyzer.md) — qr photo analyzer

### Architecture

- [docs/ARCHITECTURE.md](ARCHITECTURE.md) — Data flows, module responsibilities and credential profiles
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

- [docs/ACCOUNT_ATTESTATION.md](ACCOUNT_ATTESTATION.md) — Account setup, trust, session protocol and troubleshooting
- [docs/EXTERNAL_KEYS.md](EXTERNAL_KEYS.md) — Optional public key lookup, trust limits and provider integration
- [docs/FIPS_READINESS.md](FIPS_READINESS.md) — Offline provider boundary, evidence and deployment gaps
- [docs/GOOGLE_ATTESTATION.md](GOOGLE_ATTESTATION.md) — Google sign-in configuration and compatibility
- [docs/LICENSING_AND_COMPATIBILITY.md](LICENSING_AND_COMPATIBILITY.md) — licensing and compatibility
- [docs/REGISTRY_ADMIN.md](REGISTRY_ADMIN.md) — Offline registry operation, signing and recovery

### Development

- [.github/pull_request_template.md](../.github/pull_request_template.md) — pull request template
- [AGENTS.md](../AGENTS.md) — Engineering invariants and editorial guidelines
- [docs/CI_SHARDING.md](CI_SHARDING.md) — ci sharding
- [docs/DEPLOYMENT.md](DEPLOYMENT.md) — Hosting and production deployment
- [docs/DEVELOPMENT.md](DEVELOPMENT.md) — development
- [docs/LIVE_DEPLOYMENT_CHECKS.md](LIVE_DEPLOYMENT_CHECKS.md) — live deployment checks
- [docs/PHOTO_SCAN_BUDGET.md](PHOTO_SCAN_BUDGET.md) — photo scan budget
- [docs/PHYSICAL_PRINT_BENCHMARK.md](PHYSICAL_PRINT_BENCHMARK.md) — physical print benchmark
- [docs/QUICK_START.md](QUICK_START.md) — Local setup and test commands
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

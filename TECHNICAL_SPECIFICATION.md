# QRed technical specifications — current entry point

> **Current reference index (December 2026).** The former v1 draft at this path described an obsolete hidden-payload carrier. Do not implement that carrier. This file is a navigation index, **not** a complete normative protocol definition.

QRed is an experimental, publicly documented document-sealing format and source-available reference implementation, not a standards-body certification. The repository's [license](docs/LICENSING_AND_COMPATIBILITY.md) restricts commercial use.

## Format and trust contracts

- **Compact signed records:** [docs/COMPACT_SEALS_V3.md](docs/COMPACT_SEALS_V3.md). QRS3/QRS4 use Ed25519, QRS6 uses ML-DSA-65 and QRS7 uses ML-DSA-44. All sign metadata and canonical text or binary evidence, use bounded decompression and travel in standard binary QR byte segments.
- **Evidence and page membership:** [docs/PAGE_REFERENCES.md](docs/PAGE_REFERENCES.md), [docs/FINAL_PDF_RECEIPTS.md](docs/FINAL_PDF_RECEIPTS.md). Distinguish signed page evidence from exact-file receipt checks.
- **Appended multi-page bundles:** [docs/DOCUMENT_BUNDLES_V5.md](docs/DOCUMENT_BUNDLES_V5.md). QRED5 transports compressed signed page records on separate seal sheets, with digest-checked reassembly.
- **Printed geometry and optical recovery:** [docs/WATERMARK_READABILITY_REQUIREMENTS.md](docs/WATERMARK_READABILITY_REQUIREMENTS.md) and [docs/WATERMARK_DECODING.md](docs/WATERMARK_DECODING.md). Rectangular pale watermarks are an experimental recovery method, distinct from the standard binary QR payload.
- **OCR and discrepancy acceptance:** [docs/SEALING_OCR_ACCEPTANCE.md](docs/SEALING_OCR_ACCEPTANCE.md). The verifier recognizes visible source pixels independently, then compares the reading with signed evidence. An authentic seal alone is not proof that the photographed text matches.
- [Optional external key lookup](docs/EXTERNAL_KEYS.md) covers consent, provider selection and signature checks. [Signed issuer lists](docs/TRUSTED_ISSUERS.md) separately determine W3C issuer authorization.
- **Key identity and account-attested signing:** [docs/ACCOUNT_ATTESTATION.md](docs/ACCOUNT_ATTESTATION.md), [docs/LICENSING_AND_COMPATIBILITY.md](docs/LICENSING_AND_COMPATIBILITY.md). A key ID is not an identity certificate, and the signer's clock is not a trusted timestamp.

## Implementation and tests

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the module map and [AGENTS.md](AGENTS.md) for edit/test rules. The live code and the referenced format documents take precedence over historical drafts. If a document contradicts a passing protocol fixture, investigate and update the documentation **without** silently changing the wire format.

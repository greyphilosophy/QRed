# Architecture decision: standard QR byte segments and independent OCR

**Status:** Accepted in the current implementation; documented December 2026.

## Context

Early drafts placed signed data in QR padding after scanner-visible URL text. This was retired for standard binary byte payloads. Separately, the verifier can receive both an authenticated reference and a new photograph, which could tempt implementations to use signed text as a recognition hint.

## Decision

- Put signed QRS3/QRS4/QRED5 bytes into ordinary QR byte segments. Print the site navigation instruction separately.
- Keep rectangular pale watermark recovery as an experimental print/optical method, independent of message encoding.
- Recognize newly observed page pixels without consulting expected signed text. Compare *after* recognition and signature checking. Authenticated sealing-time OCR is allowed to corroborate an ambiguous result, not to fabricate what the camera saw.
- Keep exact-file PDF receipt validation a distinct fast path that is revoked if bytes/appearance change.

## Consequences

Real-pixel integration and deliberately changed-document tests are required. Ordinary camera apps may not present binary QR payloads readably; users open qred.org through the separate navigation QR or caption. Privacy and key-trust limitations remain as described in the linked authoritative docs.

See [COMPACT_SEALS_V3.md](../COMPACT_SEALS_V3.md), [LICENSING_AND_COMPATIBILITY.md](../LICENSING_AND_COMPATIBILITY.md), [SEALING_OCR_ACCEPTANCE.md](../SEALING_OCR_ACCEPTANCE.md), and [FINAL_PDF_RECEIPTS.md](../FINAL_PDF_RECEIPTS.md).

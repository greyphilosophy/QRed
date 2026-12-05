# QRed regression laboratory and opt-in diagnostics

## Goals

A coding agent should be able to choose a **named failure case**, reproduce it using original source pixels and production algorithms, and inspect a durable local evidence summary. The tests must reject altered text, wrong keys or disconnected handoffs where applicable; a successful QR decode is not by itself successful verification.

The allowlist is [tests/regression-lab/cases.json](../tests/regression-lab/cases.json). Every entry points to an existing maintained Vitest or Playwright test, documents its fictional fixture provenance, and states the asserted outcome. The catalog validator runs in CI; missing fixtures and renamed tests are errors, not skips.

## Run locally

From a prepared checkout (see [DEVELOPMENT.md](DEVELOPMENT.md)):

    make doctor
    make reproduce CASE=black-banner
    make reproduce CASE=ocr-acceptance
    make reproduce CASE=exact-pdf

Each run creates a new, uniquely named gitignored directory under `test-artifacts/regression-lab/<case>/<run-id>/`, so evidence from earlier runs remains available without contaminating the current result. No prior test output is deleted. Each directory contains `summary.json`, `stdout.log`, `stderr.log`, and optionally generated test artifacts. The summary contains only case metadata, fixture path, code revision, result, duration and log filenames. It **does not claim a run passed until the actual underlying test exits successfully**. No uploads or service calls are made by the lab.

The catalog is intentionally constrained to fictional public fixtures; do not add a real user's document or a live private key. Inspect stdout/stderr and image artifacts manually before sharing; build/test tools can include system paths or generated document content. The lab is for local and CI reproducibility, not a replacement for measuring physical printer/phone success rates.

## Browser scan diagnostic export (developer opt-in)

Add `?qredDebug=1` to the QRed page URL, start a camera workflow and use **Download scan diagnostics**. The button is absent in normal mode. The JSON file contains a bounded recent history of *allowlisted scanning stages, elapsed times, coarse result states and error categories only*. It contains no document pixels, QR payloads, OCR strings, public/private keys, camera identifiers, arbitrary exception messages or browser/device identifiers.

The report is retained **only in memory**, downloaded locally when clicked and never transmitted. It does not replace the original photograph when visual recovery debugging is necessary. A user must explicitly provide any separate scan photograph; never silently attach one. Do not relax the allowlist to log arbitrary worker responses.

## Interpreting outcomes

- **Recovered:** a QR decoder extracted a payload; not yet authenticated.
- **Authenticated:** all expected payload parts and the signature validate with the relevant public key.
- **Matched:** original pixels independently recognized and compared against signed evidence, with zero unresolved discrepancies or explicit human review as required.
- **Exact PDF:** an authenticated final-file receipt matches the untouched PDF; this bypass disappears after material edits.
- **Physical capture:** real printer + phone sample, distinct from simulated synthetic renders and browser-injected frames.

See [SCANNER_INTEGRATION_COVERAGE.md](SCANNER_INTEGRATION_COVERAGE.md) and [SEALING_OCR_ACCEPTANCE.md](SEALING_OCR_ACCEPTANCE.md).

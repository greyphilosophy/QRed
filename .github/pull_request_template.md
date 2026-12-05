## Goal and changed behavior

Explain what a person can do after this PR that they could not do before, or which failure is corrected.

## Evidence and reproduction

- Reproduction or fixture:
- Commands and tests actually run (not only planned):
- Expected and observed outcome:
- Negative control (wrong key, changed text, missing QR chunk, or disconnected handoff) where relevant:

## Privacy, security and compatibility

- [ ] No document text/pixels, private keys or arbitrary raw diagnostics are uploaded or persisted
- [ ] Independent OCR and authenticated-reference comparison remain distinct (if applicable)
- [ ] Printed-pixel recovery and conventional fallback are covered (if applicable)
- [ ] Offline/cache behavior and worker/camera cleanup are covered (if applicable)
- [ ] Protocol/docs updated when changing signed records or QR formats

## Review / merge

- [ ] CI checks checked against this head SHA
- [ ] Known limitations and any physical-device testing not done are explicitly stated

# Test page: QR photo analyzer

**Status: current diagnostic requirements.** The standalone [analyzer](../frontend/test.html) is a developer diagnostic, not a separate verification authority. It uses ordinary binary QR messages, not the retired hidden-padding carrier.

- Accept selected images and show a local preview, decoding progress and actionable failure if no supported QR is recovered.
- Display decoded ordinary text, QR version/module count, location where available, byte length and a bounded raw hex dump (first 512 bytes).
- Distinguish a QRed navigation link from signed payload bytes; attempt to decode supported QRed records and report recovered content or incomplete/invalid evidence. A decoded payload is not necessarily authenticated.
- Keep image and binary data on-device; make no claim of physical scan acceptance or issuer identity from a diagnostic result.

Implementation: [testAnalyzer.js](../frontend/src/testAnalyzer.js). Representative tests: [standalone analyzer](../frontend/src/testHtmlStandalone.test.js), [hex dump helper](../frontend/src/testHtmlHexDumpHelper.test.js), [QR payload recovery](../frontend/src/qr/qrPayload.test.js). See [QR compatibility](../docs/LICENSING_AND_COMPATIBILITY.md).

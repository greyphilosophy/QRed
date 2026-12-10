# Fictional W3C birth certificate

Source: [Verifiable Credential Barcodes v1.0, §1.1.1, 30 November 2026 Working Draft](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/#birth-certificate-0).
The W3C [notice and license](NOTICE.txt) apply to these sample materials.

- [bc-front.png](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/diagrams/bc-front.png) is the unchanged 500 × 386 Figure 1 illustration.
- `example-1-unsigned.jsonld` is the text of the Credential tab in Example 1 with a final newline. The original crop test compares only the date part of `credentialSubject.newborn.birthDate`. Other fields differ between the illustrations, including the locality.
- `example-1-qr.gif` is the original image decoded from the QR Code tab's data URI in Example 1. The test checks the SHA-256 of the entire published VC1- text (UTF-8, no trailing newline). This is a separate, higher-resolution example. The test makes no claim about the small symbol embedded in Figure 1.

## Scope and replay

From `frontend/`, run `npm test -- src/verifier/w3cBirthCertificate.test.js`.
All inputs and the English OCR model are local. The test enlarges a known date region and, on a second in-memory copy only, replaces the final year digit with a nearby digit from the same image. The fixture stays unchanged. QRed reads the original and changed pixels before the test loads the expected date. The test checks the comparison and review highlighting.

This is a digital crop, with known coordinates and scale. Automatic field location, physical camera capture, interpretation of CBOR-LD, issuer trust, signature and status verification are outside the original crop and transport tests. Matching the printed date alone cannot establish authenticity.

## Signed QR checks

The separate verifier tests in `frontend/src/vc/` read the original GIF and
verify its own Data Integrity proof with both contexts bundled locally.
The unsigned JSON tab supplies no data to that verifier. Example 1 displays
different proof values in the binary and QR tabs. The QR text and the GIF
agree. The fictional hospital has no independent trust entry. The original
illustration and the standalone symbol remain separate test inputs.

Run `npm test -- src/vc src/verifier/w3cScanning.test.js` in `frontend/`.
The [mobile browser tests](../../test_vc_birth_credential.py) exercise two
different edits after offline preparation.

- Change the printed birth year from 2023 to 2022 on a synthetic page while
  keeping the QR intact. The signature still passes. Automatic review must
  locate the changed date and highlight the correct digit without a manual
  crop. The PDF variant covers the original text with the changed image.
  The control image uses the same QR and the original year.
- Change the year inside the QR and keep the original signature. Verification
  must fail before showing the credential fields.

The browser tests also cover manual date selection with a separate image.
These are digital inputs. Physical capture requires separate testing.

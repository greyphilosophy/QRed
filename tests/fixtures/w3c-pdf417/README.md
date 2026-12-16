# Fictional W3C barcode fixtures

The Utopia license symbol is Figure 6 of the [30 November 2026 W3C draft](https://www.w3.org/TR/2026/WD-vc-barcodes-1.0-20261130/#dl-barcode).
The birth symbol carries the exact text from the [Example 1 QR fixture](../w3c-birth-certificate/README.md). It was rendered with BWIPP via bwip-js, 15 columns, scale 2 and padding 10. This transport is a QRed compatibility option. Both are digital images. The [W3C notice](../w3c-birth-certificate/NOTICE.txt) applies.

The separate `license-unsigned.png` is a synthetic DL with four printable
fields and one truncation flag. It exercises the consistency check with
matching and altered fictional fronts. It contains no proof. Render it with
bwip-js 4.11.4 using `pdf417`, 6 columns, scale 4, padding 10, a white
background and this JavaScript string as the payload.

```js
"@\n\x1e\rANSI 999999100001DL00310050DLDCSSMITH\nDACJOHN\nDBB04191988\nDAQF987654321\nDDEN\r"
```

## AAMVA version 12

`aamva12.json` contains a fictional card, two public DER certificates
and two PDF417 PNGs in Base64. The issuer is 999999 in fictional US-XX.
Python cryptography generated disposable P-256 keys and signed the UTF-8
barcode with SHA-256, zeroing SIG and omitting the unsigned DCF row and
following line feed. Python's `base64.a85encode` encoded the raw 64-byte
signature. No private keys are included. The browser clock is fixed at
December 15, 2026 within both certificates' validity periods.

Both PNGs use bwip-js 4.11.4, PDF417, 10 columns, scale 3, padding 10
and a white background. The second changes SMITH to SMYTH without
re-signing. The browser test generates separate matching and altered
fronts and checks OCR without a network connection.

## Local public key check

`key-check.json` contains three synthetic PDF417 PNGs, a disposable
compressed public point and its SHA-256 fingerprint. These fictional cards
claim issuer number 636001 to test that the real New York key remains in
effect. No issuer signed these samples.

Python cryptography signed three different license numbers with one
disposable P-256 key and SHA-256. Each ZNB placeholder contained as many
ASCII zeros as the intended Ascii85 value. The DER signatures were
resampled until Python's `base64.a85encode` produced 88, 89 and 90
characters respectively. The PNGs use the same bwip-js settings as the
version 12 fixture. No private key was retained.

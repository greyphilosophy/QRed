# ISO mdoc interoperability fixture

`annex-d-response.b64` contains the 3,562-byte fictional mDL DeviceResponse
from ISO/IEC 18013-5:2021 Annex D. It is Base64 of the concatenated hex
constant `ISO_18013_5_ANNEX_D_DEVICE_RESPONSE` in the Multipaz test suite.
The decoded CBOR bytes are unchanged. Copyright 2022 The Android Open Source
Project. See the [upstream test vectors](https://github.com/openwallet-foundation/multipaz/blob/f674e76e83262c3c93aa1e821a9f2196b1108f89/multipaz/src/commonTest/kotlin/org/multipaz/mdoc/TestVectors.kt)
and [Apache License 2.0](LICENSE.txt).

`annex-d-transcript.b64` contains the 582-byte tagged
`ISO_18013_5_ANNEX_D_SESSION_TRANSCRIPT_BYTES` from the same test vectors.
The published fictional reader key and original transcript check the device
MAC independently. The nearby wallet simulation uses the fictional device
keys and signed items with a fresh QR session transcript. Tests change the
transcript, proof and disclosed items to exercise rejection.

`utopia-iaca.b64` contains the 466-byte public Utopia IACA certificate
published as hexadecimal DER in Annex D.5.2. It signs the document signer
certificate carried by this DeviceResponse. Tests supply this anchor
explicitly. [ISO/IEC 18013-5:2021, Annex D.5.2, pp. 129–130](https://law.resource.org/pub/us/cfr/ibr/inc/iec/iec.18013-5.2021.pdf)

| Decoded fixture | SHA-256 |
| --- | --- |
| DeviceResponse | `a61b7e50d102b05e41df8ccb11d9cef91edbcea141b15a4a1e1a5742fbb99b62` |
| SessionTranscriptBytes | `f823ac566e22b2106c9b7c02fadc7482e559a1de8a809b56c828779e6d67570e` |
| Utopia IACA | `6bdac7eb36008bafe71f199e5da3cf498c35c16100d748ddb1044f6643c0f829` |

Run `npm test -- src/mdoc/` from `frontend/`. The fixed
verification instant is 1 January 2021, within the published validity
period. The document discloses six issuer-signed elements, including
the family name Doe, document number 123456789 and issue date
2019-10-20. The original contains a device MAC tied to the example's
session. The file-import tests check issuer data only.

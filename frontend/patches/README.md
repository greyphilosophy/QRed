# jsQR optical recovery fixes

`jsqr+1.4.0.patch` retains three optical recovery fixes:

- Try adjacent valid grid dimensions when the finder-pattern estimate is off.
- Accept a module sampler for low-contrast watermarks obscured by printed text.
- Correct the version-23 alignment-pattern center from 74 to 78.

The locator groups the preceding row's runs into 32-pixel horizontal buckets.
It checks overlaps in those buckets and keeps the earliest matching run in
the original order. It skips alignment for estimates outside the range of
all supported grids and their adjacent retries. See the
[photo scan budget](../../docs/PHOTO_SCAN_BUDGET.md#when-a-reader-can-stop-early).

The standard `binaryData` result contains the complete error-corrected message.
QRed uses an ordinary byte segment and does not expose or inspect QR padding.
There is no `correctedData` extension or post-terminator payload recovery.

The dependency is pinned to 1.4.0. `npm ci` applies the patch through
`postinstall`; `npm start` and `npm run build` also apply it to cover cached
dependencies. Patch failures stop installation/builds. When updating jsQR,
review and regenerate the patch, then run the damaged-seal regressions in
`src/qr/bytePayloadRecovery.test.js`, watermark tests, and browser tests.

Still-photo callers can additionally provide `shouldContinue()`. The optional
hook checks grayscale columns, binarization region rows, locator rows and
candidate work, and the boundaries around QR extraction/module sampling.
Expiry returns `null` through a private per-invocation sentinel. Errors from
the callback or decoder still propagate. A completed QR result is unchanged;
no partial matrix or payload is returned. The same optical rules apply with or
without the hook. The finite QR matrix decode
itself is not interrupted, so this is cooperative rather than a hard real-time
limit; the photo worker watchdog remains necessary. Run
`src/qr/jsQrDeadline.test.js` when changing the hook, along with the optical
regressions above. Keep checks outside upstream catch-and-ignore blocks so
cancellation and caller errors cannot become ordinary decoding failures.

Upstream: <https://github.com/cozmo/jsQR> (Apache-2.0; its license is retained
in the installed package). Patch workflow: <https://github.com/ds300/patch-package>.

# Tesseract initialization failures

`tesseract.js+6.0.1.patch` rejects `createWorker()` and terminates its worker
when language loading or engine initialization fails. Upstream swallows that
failure after rejecting an internal job, leaving the caller's startup promise
pending. This matters when a user goes offline before language data is cached.
The browser regression `test_missing_ocr_language_resource_fails_and_retries`
returns a real 404 for the model and checks that the reader reports an error
and can subsequently load successfully. Recheck this behavior when upgrading
Tesseract; its Apache-2.0 license is included with the deployed OCR resources.

## Birth credential dependency notices

The patches for `@digitalbazaar/credentials-context` and `varint` add
distribution notices only. See the [review and sources](../../docs/THIRD_PARTY_NOTICES.md#birth-credential-verification).

# Experimental Falcon message recovery

`@noble+post-quantum+0.8.0.patch` extends the pinned JavaScript implementation
of padded Falcon-512 and Falcon-1024 for [QRed v8 and v9](../../docs/COMPACT_SEALS_V3.md#experimental-falcon-mrm-1024-and-falcon-mrm-512).
The import path validates the public encoding or reconstructed private
basis using the existing library checks.
The standard signing path still computes its own hash point. The MRM path
accepts one target of 512 or 1,024 coefficients per attempt and returns both short
polynomials. Sampler input uses the existing hedged coin generator with
48 fresh bytes and a message of `0x79` (512) or `0x7a` (1024) followed by the target as big-endian
16-bit words. Recovery uses the library's decoders, norm bound and NTT.

This patch is specific to QRed and has no independent security review.
Recheck the sampler, cleanup, byte encodings, norm and padding on any
[upstream](https://github.com/paulmillr/noble-post-quantum) update.
Run a clean install, `src/falconMrm.test.js`, `src/pdf/finalPdfReceipt.test.js`
and the offline key-management browser tests. Preserve the MIT license.

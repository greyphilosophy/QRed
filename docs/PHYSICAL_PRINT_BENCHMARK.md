# Physical print-to-phone acceptance benchmark

Synthetic PDF tests and saved-photo replay do not establish reliability with
real paper, printers, sensors, autofocus and phone performance.

## Test materials

Download the `qred-watermark-print-test-pack` artifact from the CI run for
the **same candidate commit** as the QRed build being tested. It contains
fictional `*-SEALED.pdf` and source PDFs, a disposable test public key,
digital-control results, printable instructions and a blank
`PHYSICAL-RESULTS.csv`. Do not use a stale feature-preview deployment.

## Protocol

1. Print the sealed PDFs on US Letter at **Actual size / 100%**, first at
   300 DPI, then 150 and 600 DPI where supported. Note printer model,
   DPI and scaling. Test A is black-text/rectangular watermark, B is colored
   text with a possible square fallback, and C is four QR parts.
2. On a real phone/browser, open the exact candidate QRed build, grant
   camera access and frame the entire print. Include bright diffuse,
   dim/uneven lighting; pale and dark backgrounds; straight, angled and
   gently curved paper. Record the real first attempt, including failed
   framing, no native shutter and timeouts. Never discard failed attempts
   and count just the best photo.
3. Record **acquisition**, **full seal payload recovered**, **signature
   authenticated** and **visible text agreement** separately. A QR payload
   alone is not proof of authenticity; an authenticated signature is not
   proof that the photographed page matches the original. Record the
   visible verdict and time until that verdict.
4. For each phone/layout, make clearly labeled altered controls using
   fictional copies: change a visible date digit, add a word and delete
   a field while preserving the printed seal. Confirm the specific
   alteration is localized in review or rejected. An unrelated OCR
   warning is **not** detection; a modified digital PDF receipt failing
   alone is **not** OCR detection. Avoid private/real documents.
5. Exercise camera cancel/retake/Finish & clear, orientation changes and
   prepared-offline mode. Report a selected saved-photo path separately;
   it must not be counted as a successful native camera capture.

## Recording results

Add **one row per attempt** to `PHYSICAL-RESULTS.csv`. Use these values:

| Column | Allowed values |
| --- | --- |
| `sample` | `01-single-black`, `02-single-color-logo`, `03-quad-dense` |
| `case` | `unchanged`, `changed_digit`, `added_word`, `deleted_field` |
| `path` | `camera_auto`, `camera_manual`, `saved_photo` |
| `acquisition` | `yes`, `no` |
| `seal_recovered` and `authenticated` | `yes`, `no`, `not_reached` |
| `visible_verdict` | `matched`, `review`, `mismatch`, `not_reached` |
| `alteration_localized` | `yes`, `no`, `not_applicable` |

Also record the candidate SHA/URL, attempt number, printer DPI/scaling,
phone/browser, lighting, surface, angle/curvature, elapsed time and a short
non-sensitive failure code. Keep original photos and any private diagnostic
data locally; never automatically upload files, raw OCR text or private keys.

Report **fully authenticated and visibly matched unchanged camera
attempts / all unchanged camera attempts**, by phone, browser, layout
and print DPI. The provisional watermark target is **at least 9 of 10 at
300 DPI**, not 9 of 10 cherry-picked decodes. Report localized alteration
detection and false matches separately. An empty results CSV means
**physical acceptance is not established**, regardless of synthetic tests.

See [watermark readability requirements](WATERMARK_READABILITY_REQUIREMENTS.md)
and [scanner workflow](SCANNER_ACCEPTANCE.md). Issues #210 and #214 remain
examples that require real-photo retesting.

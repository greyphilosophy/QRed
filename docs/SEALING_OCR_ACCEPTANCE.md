# Sealing through OCR acceptance

Recovering all QR parts and authenticating their signature establishes that the
signed reference survived. Acceptance also requires comparing that reference
with the visible page and checking what the user must review.

The existing browser test
`test_real_stamped_pages_separate_markings_and_detect_edits` covers fresh sealing
of large native text with automatic/footer layouts. It allows separate review
items for QRed markings. The suites here add graphic lettering, the default
watermark layout, and an explicit requirement that an unchanged supported page
finish with **zero total review items**.

## Required behavior

| Case | Required result |
| --- | --- |
| Clear fictional page, freshly sealed | Graphic lettering is included in the signed text, all signed QR parts are optically recovered, the signature is valid, and the final review queue is empty. |
| Illustrated fictional notice, freshly sealed | The same complete workflow succeeds with a pictogram, several rows of raster lettering, a separate title column, a dark banner, smaller body text, and an underlined contact address. |
| Year changed from `2037` to `2032` | The original seal still authenticates; a review item identifies the changed digit at the year field. |
| Banner changed from `Orientation Complete` to `Orientation Incomplete` | A review item identifies the change in the banner region. |
| Signed safety-briefing line removed | A review item identifies the missing signed text at its original location. |
| Text added outside signed lines | A review item identifies the added wording at its visible location. |
| QRed's navigation panel is printed in verified clear source space | The same real OCR/comparison workflow finishes with zero review items. |
| A copied QRed navigation panel covers the signed year | The original seal still authenticates, but the hidden year remains a located review finding even though the navigation QR decodes. |
| Two-page sheet workflow with an edited amount on page 2 | Page 1 stays clear; page 2 shows both the original and edited amount with a usable location preview. |

An unrelated warning cannot satisfy a deliberate-edit test. The expected words
and location must be present. Likewise, a valid signature alone cannot satisfy
an unchanged-page test.

### Birth certificate field comparison

The [W3C profile](ARCHITECTURE.md#birth-certificate-qr) supplies signed
values without a page reference or layout. The [browser tests](../tests/test_vc_birth_credential.py)
reuse the same [fictional QR](../tests/fixtures/w3c-birth-certificate/README.md)
on synthetic pages. Editing the print must leave the signature valid. All 11 fields in
the control image must match. Changing the printed date from `2023-10-05`
to `2022-10-05` must automatically open a review item at the date, highlighting
the fourth year digit. This applies even when the PDF contains covered text
with the original year. A missing-field warning or unrelated discrepancy
cannot satisfy this check. Other page text lies outside the signed fields.

## Production connections exercised

`frontend/src/verifier/sealingOcr.acceptance.test.js` starts with the committed,
unsealed PDFs in `tests/fixtures/sealing-ocr/`. It calls the production sealer,
including real source OCR, then opens the delivered PDF through the production
scanner. Recovered QR bytes must match the freshly created signed parts and
authenticate with the published test key. The scanner's rendered page goes
through the real OCR preparation and reader, page comparison, and review-item
construction. The tests exercise both watermarks and separate seal sheets.

The Node harness adapts canvas creation and PNG transport for the native
Tesseract worker. It does not provide fake recognized words, a known QR layout,
decoded payloads, a comparison verdict, or reference text as recognition hints.
OCR pass images and observations are diagnostic output, not fixtures supplied
to recognition.

`tests/test_sealing_ocr_acceptance.py` performs the actual browser workflow:
choose the fictional PDF, seal it, download the result, remove only its new
terminal final-file receipt for the unchanged OCR control, reopen the comparison
copy, and wait for automatic OCR. Removing that nonvisual comment preserves every
other byte and keeps this suite exercising the content-comparison path. It checks
unchanged and changed-digit copies under
both the default Watermarks option and separate seal sheets. The sheet cases
keep the QR payload away from the edited source text, so browser OCR has an
independent control when an on-page watermark cannot be recovered. Both routes
must authenticate the original page and satisfy the same final review and
localization requirements. Cached local resources are prepared before an
offline network guard is enabled. No test-only application entry point supplies
a verification result.

`tests/test_exact_pdf_verification.py` separately opens the intact downloaded PDF
on both verifier routes, using both watermarks and appended seal sheets. Its
browser transport observer requires zero real Tesseract `recognize` messages
while the exact-file result and authenticated preview appear. A zero-QR
replacement must revoke that result, and reopening the same file must work.
A visibly edited copy carrying the old receipt must fail exact verification,
run real OCR (also proving the observer is active), and locate the changed year.
Both paths operate under the same offline network guard.

Time-dependent signing uses a fixed date. Retry deadlines and browser timers
continue to use real time. The heavy Node suite runs on one worker so parallel
OCR jobs do not consume each other's cooperative retry budgets.

## Focused regressions

`frontend/src/pdf/sourceOcr.fragments.test.js` isolates source text assembly:

- A tall, isolated graphic mark sharing an OCR line ID must not discard clear
  neighboring lettering or become part of that lettering's signed geometry.
- Both a distant mark and a close, tall mark on a different baseline must be
  separated. Mixed-size text on the same baseline must remain together.
- A genuine inline digit stays present; an uncertain inline negation is never
  silently removed to manufacture a clearer phrase.
- Thin minus signs and small apostrophes, periods, and commas stay with their
  phrase. Separating a distant field must preserve its single digit or letter.
- Native PDF text is not signed twice, and repeated graphic names retain their
  separate locations.

`frontend/src/verifier/photoOcrRetry.geometry.test.js` isolates retry planning:

- An engine line ID alone cannot join distant columns or different baselines
  into a single-line retry crop.
- A broad residual crop cannot suppress a useful signed-line retry merely
  because their empty padding overlaps.
- Genuine complete lines and wide signed field rows remain intact; additions
  outside signed rows remain reviewable.
- A different low-confidence digit cannot be excused by a nearby recorded
  source misreading.

These cases use invented words and coordinates. They test behavior, rather than
requiring a particular internal grouping algorithm.

`frontend/src/qr/pageAlignedForeground.integration.test.js` keeps the exact
Chromium raster that exposed the changed-year recovery failure. The public,
fictional image is hash-pinned in `tests/fixtures/sealing-ocr-browser/` with its
capture provenance. The ordinary page scanner must recover its exact signed
payload and authenticate it without changing the input pixels. Expected payloads
are used only in assertions, never as decoding inputs.

The associated sampler controls cover gray and colored foreground, uneven
illumination, and blur. Finder-pattern measurements distinguish pale watermark
ink from darker foreground. Missing samples still go through ordinary QR error
correction and signature verification; scanner budgets and verification rules
are unchanged.

The rotated-page regression in `frontend/src/pdfWatermark.test.js` exercises
the actual PDF-input scanner at 0, 90, 180, and 270 degrees, plus an independent
Poppler rendering of the visible CropBox. Each requires the complete exact
payload set and valid authentication. Rendered PDF rotation travels with the
unrotated crop bounds so the scanner selects the one known viewing orientation;
planning coordinates and photo-search allowances remain unchanged.

`frontend/src/verifier/photoOcrArtifacts.test.js` checks the dark-banner reread.
The reader measures an actual connected flat fill, reads its complete crop with
a reversible color inversion, and preserves the retained page. A disappearing
punctuation observation can be resolved only when the confident independent
reading and original pixels account for it. Faint and colored additions,
continuing strokes, signs, digits, and negations remain reviewable. Candidate
merging also prevents overlapping replacements from dropping an outside word.
Discovery and proof have separate bounded work allowances shared across a read.

`frontend/src/verifier/photoNavigationInk.test.js` checks QR-shaped OCR noise.
After a real optical decode identifies the compact navigation link, every
original RGBA pixel of its symbol and quiet zone must exactly match the printed
vector pattern. Only OCR boxes entirely within that complete proven square can
be cleared, including boxes that spill from the modules into the verified quiet
zone. A one-level faint pixel, a colored pixel, or added wording in a light
module or quiet zone prevents proof. Nearby text and missing signed content
remain reviewable even when the navigation QR still decodes.

When a caption suggests a first-page navigation code, the verifier searches
a bounded crop. If the usual midpoint cutoff finds no code, it can retry
once at 40% of the measured ink-to-paper range for the standard URL or a
weak q/g ambiguity. Only a decoded version 1 QRed link in the expected
position can establish the caption location. An unconfirmed caption remains
a visible marking with its original spelling in recognition details. The
standard printing label is separate from signed wording. The original and
contrast-assisted readings both contribute markings. Identical readings
at the same location share one decision.

For extra text, the review separates reliably located word groups with a
gap greater than four word heights. Each group has its own decision, page
highlight and local close-up. Signed replacements, ambiguous word-to-box
mappings and overlapping readings of one table rule stay together.
Review choices leave the underlying comparison and signature unchanged.

The full navigation panel, including its white backing and caption area, is
also checked against reliably registered signed text rows. A panel overlapping
such a row requires located review independently of what OCR happens to read
inside it. Neither a decoded URL nor a lossy white-looking thumbnail establishes
that the panel may cover document content. This accounts for recognizable
navigation artwork without claiming to authenticate its historical placement.

Before printing a navigation panel, sealing requires its entire backing area
and clearance to be exactly white in the original raster. Text-only instructions
may use uniform pale paper, but a one-level color difference is still occupied
source ink. Focused tests render real very faint PDF text to verify that these
placement checks cannot erase it.

New watermark navigation captions use eight-point Helvetica Bold to make the
URL's descender more legible. The wording, panel size, baseline, OCR confidence
threshold of 85, and bounded 2×/3× rereads remain unchanged. Print tests inspect
the actual PDF text bounds and every raster pixel outside the checked panel;
controller tests retain exact 84/85 boundary and changed-URL controls.

For a weak doubled first letter in the URL beside a decoded first-page
navigation QR, the enlarged reading must cover the original URL. When the
2× crop reads the exact caption across the entire URL box and a confident
3× crop independently agrees, compare the 3× edges at the original pixel
resolution. A one-third-pixel difference can still cover every source pixel
center. Losing a source row or column leaves the original finding available
for review. The overlay always uses the original boxes. This adds no OCR pass.

In the default Watermarks mode, a failed navigation QR uses the existing
complete seal-sheet fallback for instructions while retaining the readable
page watermark. This avoids adding a bare caption that the verifier cannot
identify through a decoded navigation link. The automatic/footer modes retain
their existing smaller text-instruction fallback.

## Fixtures and provenance

The fixture generator creates original fictional workshop notices and draws
their raster logos from simple shapes and Liberation Sans lettering. The PDFs
embed their body fonts. No private document, transcript, personal record, or
copied logo is included. `manifest.json` records input hashes, expected graphic
phrases, and the regions used for controlled edits.

To regenerate the fixtures, install ReportLab, Pillow, PyMuPDF, and Liberation
Sans, then run from the repository root:

```sh
python3 tests/fixtures/sealing-ocr/generate.py
```

Review both generated page previews and the manifest before committing a
fixture change. CI reads the committed PDFs; it does not regenerate them with
uncontrolled system fonts or library versions.

## Running and inspecting failures

From `frontend`, after `npm ci`:

```sh
npm test -- src/pdf/sourceOcr.fragments.test.js src/verifier/photoOcrRetry.geometry.test.js
npm test -- src/verifier/photoOcrArtifacts.test.js src/verifier/photoNavigationInk.test.js src/qr/pageAlignedForeground.integration.test.js
QRED_TEST_ARTIFACT_DIR=../test-artifacts/sealing-ocr-node npm test -- src/verifier/sealingOcr.acceptance.test.js --minWorkers=1 --maxWorkers=1
npm run build
```

For the browser workflow, start the production preview and use the repository's
Python/Playwright dependencies and installed Chromium:

```sh
# From frontend:
npm exec vite preview -- --host 127.0.0.1 --port 3000
# In another shell, from the repository root:
QRED_BASE_URL=http://localhost:3000 QRED_TEST_ARTIFACT_DIR=test-artifacts/sealing-ocr-browser pytest -v tests/test_sealing_ocr_acceptance.py
```

CI gives the heavy Node suite its own job and the browser workflow its own E2E
shard. Artifacts are uploaded on failure as well as success. Inspect the first
failing stage: source OCR availability/coverage, sealing, exact QR recovery,
authentication, verification OCR, localization, or final review queue. The
artifacts retain the synthetic PDFs, OCR observations and review evidence so
those failures are distinguishable.

All acceptance assertions are ordinary required tests. Known application
defects must remain visible failures; do not skip them, mark them expected to
fail, accept a current nonzero review count, or reduce the fixture until the
failure disappears. Changes introducing unmet requirements remain a draft until
the corresponding behavior is fixed and verified.

## Scope of the result

The original recognition pass still supplies native text and high-confidence
artwork lettering. A separate pre-stamp reading uses the same raster profile
as PDF verification. For disputed tokens, the v2 page body authenticates the
OCR text, score, location and an exact SHA-256 image witness. The witness
covers the whole signed row and word, or the word box for unlisted artwork.
Only a unique repeat in the original verification pass with identical pixels
can resolve a discrepancy. Signed wording is never sent to the recognizer.
A repeat with different pixels is labeled “Same OCR reading at sealing”;
this includes the case where a visible edit actually spells the original OCR
mistake. Both confidence scores remain visible. The older format, additions,
missing words, conflicts between reads and navigation overlap checks keep
their existing behavior. Registered photographs can identify a repeated
observation, but never qualify for an exact PDF-raster witness.

Digital PDF and browser acceptance also do not establish physical print/photo
reliability. Keep the camera and physical acceptance gates in
`SCANNER_ACCEPTANCE.md` and `WATERMARK_READABILITY_REQUIREMENTS.md` separate.

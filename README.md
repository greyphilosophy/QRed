# QRed

QRed is a publicly documented experimental format and reference implementation for tamper-evident document sealing and verification. It is not a standards-body certification.

QRed encodes the signed contents of a document into one or more QR code seals printed alongside the document. Seal QR codes carry the signed binary record in an ordinary QR byte segment. A separate navigation QR opens qred.org from the first footer, a readable first-page watermark, or an appended seal sheet.

No app installation is required.

Local seals use compact v3 binary records with signed text, timestamp, key ID,
and page context. Issuer names are omitted. Older seals must be re-sealed.
Image-only pages carry a signed grayscale visual reference; blank pages carry an
explicit signed blank-page marker. Text pages use spare capacity for line positions
and an approximate visual reference, without adding QR codes. Experimental
watermark mode uses one page-filling QR or splits overflow into four balanced
quadrant QRs. Full-page watermarks share one document-wide margin: **0.75 inch
by default, or 0.5 inch when any original page has sufficient visible ink
within half an inch of an edge**. Square fallbacks retain 0.75-inch clearance.
The minimum module-size check may rule out four dense v40 symbols on US Letter. The original
PDF content itself remains unchanged and may still reach closer to an edge;
for best results print at 100% / Actual size. Explicit footer mode retains ordinary QR counts up to four. See [page references](docs/PAGE_REFERENCES.md) and
[Compact seals v3](docs/COMPACT_SEALS_V3.md) for scope, compatibility, and tests.
Supported PDF forms are automatically flattened before text extraction and
signing. Text fields and dropdowns are checked against their saved appearances;
unsupported or inconsistent forms stop with an actionable error. Review the
values in the downloaded copy. Missing fonts or character maps stop sealing
instead of signing only the readable portion of a page. Checkbox/radio marks
remain visible graphics and are not authenticated by the text signature.

# Developer orientation

Coding agents and contributors should begin with [AGENTS.md](AGENTS.md), the [architecture map](docs/ARCHITECTURE.md), and [development quick start](docs/QUICK_START.md). Historical drafts in the repository are not authoritative for QR transport or OCR verification.

For release checks, use [live Cloudflare deployment smoke tests](docs/LIVE_DEPLOYMENT_CHECKS.md)
and the separate [physical print/phone benchmark](docs/PHYSICAL_PRINT_BENCHMARK.md).
A green synthetic CI run does not establish physical print/camera reliability.

# Quick Start

## Run the demo

```bash
git clone https://github.com/greyphilosophy/QRed
cd QRed
cd frontend
npm ci && npm start
```

The demo app runs at `http://localhost:3000`. Local private-key sealing and QR processing run in the browser without a backend. Optional account sealing uses a Cloudflare Worker to attest deterministic, unsalted SHA-256 page commitments; PDFs and document text stay on the device. A party with access to Worker request data could correlate repeated commitments or test guesses about known contents. See [account sign-in setup](docs/ACCOUNT_ATTESTATION.md).

Use Node 24. For PDF raster regression tests, install `poppler-utils`
(`pdftoppm`).

## Start the development server

```bash
cd frontend
npm install
npm start
```

Open `http://localhost:3000` in your browser. Click "Seal PDF" to open a PDF from your device and seal it in-browser.

## Generate signing keys and seal a PDF

1. Open the PDF sealing tool and click **Generate key pair**. QRed creates a fresh Ed25519 pair using the browser's secure random generator and fills both key fields. Use HTTPS or localhost with Web Crypto support.
2. **Save private key** and keep the file private. It is an unencrypted text file; QRed does not keep a copy, and closing the tool or reloading clears it. Anyone with this key can sign as you.
3. **Save public key** to share with recipients through a trusted channel. This file contains only the public key.
4. Choose a PDF and click **Seal and save PDF**.
5. To test your seals on the same page, click **Use public key to verify**. This sets the key in **Verify collected seals**, where you can scan or choose the QR images from your sealed PDF. Recipients can open **More options** under **Check document**, choose **Use issuer public key**, then **Open issuer public key file** before scanning or choosing a document. The key-file control is also available in the document check and standalone verifier.

Letter-to-legal sealing preserves the original letter content at its original
size and uses the added three-inch footer for QR seals. One or two seals are
2.75 inches square, including their quiet zones, with a quarter-inch bottom
print margin. Larger sets use the grid that allows the largest codes within
that same footer. If the first page uses footer seals, its footer also includes
a separate half-inch navigation QR opening `https://qred.org/`. The layout uses
an empty grid cell or reserves a separate column, keeping all quiet zones clear
and enforcing the existing minimum seal-module size. Later footer pages retain
the **Verify at qred.org** caption without repeating the navigation QR. The
caption sits beside the codes where space permits, otherwise above them.

**Watermark with appended overflow** is the default page layout. QRed keeps
readable watermarks on each original page. If any page needs an appendix, QRed
compresses all signed page records together into a complete document bundle.
**Append seal sheets** puts that bundle on additional pages without marking the originals.
Both layouts preserve the original page sizes and supported form fields.
Up to six codes share a seal sheet in two columns and up to three rows,
with larger codes wherever fewer seals leave room (including the last sheet).
Only the sheet is labeled; each code carries its piece index inside the QR.
Neighboring codes share a four-module quiet zone, and the bottom page margin
supplies the last row's quiet zone without a footer or extra white borders.
Shared compression can reduce their number; each original page keeps its signature.
The [document bundle format](docs/DOCUMENT_BUNDLES_V5.md) retains compatibility with older page seals.
Each sheet has three printed steps:
scan its small navigation QR with the phone camera to open QRed.org, use QRed to
scan every large seal on all seal sheets, then photograph each original document
page in QRed for text or visual comparison. Collect bundle pieces in any order;
all are needed before its original pages can be checked. Choose **Individual seal**
in the camera to read a large code up close without the page-corner capture gate.
Follow QRed's prompts to review the results.
Opening the combined PDF pairs the signed references with the corresponding original pages.

**Automatic** and **Pale watermark (experimental)** use a clear footer when a
watermark cannot be placed or recovered. Footer layouts can also be selected directly.

Watermarks preserve the original paper
dimensions, text size, rotation, and crop on pages where watermarks are readable. An optional half-inch conventional QR opens
`https://qred.org/` from a clear area on the first page; pale QR watermarks carry
each page's signed data. The watermark uses 10% black by default. A page that fails the lighter placements can use the previous 13% ink after passing the same checks. Both use multiply blending to
keep the pattern pale and document text intact. Use QRed's camera or image picker
to read the watermarks.
The navigation code contains no document data and is ignored during verification.
Placement checks rendered pixels, including graphics, before using a blank area.
Text pages with embedded logos or pictures are eligible for watermarks; the
rendered recovery check determines whether the seal remains readable.
QRed first tries the full-page rectangular layout when its modules meet the
minimum printed size. It checks exact payload recovery from a clean render and
a softened/shaded simulation. If that fails, a rendered obstruction map helps
select a smaller square fallback, which must also pass recovery checks.
The navigation panel may cover watermark modules, but must avoid original page
marks and preserve its own quiet zone. Both the link and every signed chunk
must remain readable. If the link cannot fit, QRed tries a text-only
**Verify at qred.org** instruction. In the default layout, image-only and blank
pages have their seals on appended sheets. In layouts with a footer fallback,
these pages use a clear footer. A page also falls back
to a footer if neither navigation nor its text instruction can fit safely, its watermark is too dense, or
QRed cannot recover it from the rendered output. Other pages retain their watermark
layout. Footer fallback expands letter pages to legal size and shrinks other page
contents to make room; the completion message lists the affected pages.

Watermark recovery uses QR module geometry to sample pale neutral-gray ink
around dark or colored foreground text, with uncertain pixels excluded from
the decision. The page can carry up to four conventional QR symbols, in a
2×2 watermark layout where space permits. See [watermark decoding](docs/WATERMARK_DECODING.md).
In experimental watermark mode, QRed uses page-filling rectangular QR
modules, page-corner perspective correction, and virtual quiet zones. Ordinary
QR decoding remains a fallback for square layouts and close-up photographs.
This preserves optical layout support, not support for retired padding-format payloads.
[Readability requirements and acceptance tests](docs/WATERMARK_READABILITY_REQUIREMENTS.md)
remain the release gate, and **physical 150/300/600-DPI print/phone verification
is not yet established**. Recovered data still requires the same
cryptographic signature verification. Digital rendering tests cover opaque white
backgrounds, text overlap, multiple pages/chunks, and both PDF.js and Poppler.
They do not establish print-camera reliability. Test a printed copy before
sharing: pictures, bold text, lighting, grayscale printing, and photocopying can
destroy information in a pale watermark.

Each seal uses the smallest QR grid that fits its actual payload, then the
strongest error correction that fits that grid. Smaller payloads therefore
produce fewer, larger modules within the same printed square. This favors
module size over adding error correction that would require a larger grid;
callers can still pin a correction level when needed.

When a page needs multiple codes, QRed keeps the minimum code count and balances
the complete payloads, including the first code's signature, to reduce the
largest grid. If balancing cannot reduce it, the original split is retained
so a smaller final code does not grow unnecessarily. Printed sizes stay the same.

Both camera views prefer the rear main camera at 1× and show a page-shaped guide.
When camera names and listed capabilities are inconclusive, startup briefly
checks the live rear lenses for continuous focus and light support before showing
the selected preview. This works on a first visit without a saved camera choice
or flashlight toggle, and keeps the light off. Discovery is bounded and restores
the best working camera if another lens is slow, unavailable, or no better.
Keep all four page corners visible and avoid glare. Lens selection depends on
what the browser exposes. In dim light, turn on **Flashlight** to light the page
while framing and taking the photo. An available light button briefly sparkles
to make it easier to find; reduced-motion settings use static accents instead.
Cameras with only a shutter flash show
**Photo flash**. If the camera has yet to report a light, **Try flashlight**
checks it directly. On request, QRed also checks other available rear document
cameras for a working light. A camera confirmed by the light or framing control
is remembered only while this page stays open and reopened with lighting
initially off. Reloading chooses automatically again; camera preferences are
not saved in browser storage, and previously saved preferences are removed.
Turning the light off keeps that camera. If a remembered camera
is no longer available, QRed falls back to normal rear-camera selection. On a
first visit, reported focus and light capabilities take priority over a generic
“wide” label. If the browser exposes no usable light, select
**Use phone camera** to take a photo with the device’s own flash controls.
Accept the photo to check it, or cancel to return to the scanner. Lighting
is optional and starts off when you open the scanner.
Automatic and manual full-page scans each take one high-resolution photo. Keep
the page framed until the captured notice appears. QRed reads the seal and
compares the printed text from that same photo. After an unsuccessful scan,
**Save scan photo** downloads the camera photo in a ZIP without recompressing its
image data. It includes `qred-scan.json` with the settings reported immediately
before the shutter request, requested photo settings, source/working dimensions,
capture guidance and QRed build revision. Supported JPEGs also carry that record
in XMP, so an extracted image keeps its capture context. Existing camera metadata
is preserved. Non-JPEG and compound HDR/motion-photo files retain their original
bytes and use the JSON record. Unreported settings and unmeasured lens calibration
remain unknown; saving metadata does not itself correct distortion. See the
[scan metadata format](docs/SCAN_PHOTO_METADATA.md). Use
**File** on the homepage, or **Browse files** in the scanner, to reopen it from Downloads. Older scan ZIPs open their first
numbered photo. **Choose photo** opens the photo picker.
Live scanning uses a background worker with one frame in flight and no queued
frames. It rotates through bounded attempts and disables lengthy alignment
refinement so the operator can adjust the camera. Selected images and
**Capture now** use a cancellable worker with longer recovery fallbacks.
A fast bounded attempt comes first; original-resolution pixels remain available
for harder pages. **Cancel and resume camera** returns from still-photo recovery
to the same camera stream. Signature verification still checks the recovered
signed payload and trusted key.

Start the camera once, then move between seals. It stays open while QR pieces or
PDF pages are missing, ignores repeated scans, and stops when the expected pages
are collected (or verification fails). Progress shows the current page's QR count
or the document's page count. Any piece identifies its page's chunk count; a split
page must be reconstructed before its document page count is available. Counts
from unverified signatures are labeled as unverified. Different document roots,
keys, timestamps, or page counts are kept separate. If a collection contains pages
from different documents or signing versions, both verifiers display a **Mixed
document pages** warning. A current cover attached to older signed results does
not complete either document, even when every individual seal is authentic.
If you intentionally scan multiple documents, their pages remain separate and
completion counts apply only to the active document. Check that the cover and
all remaining pages belong to the intended version. Use **Close** to pause scanning
or **Clear collected seals** to start a fresh collection on the homepage.

Choose **Open PDF to verify** on the homepage or `verify.htm` to read seals from
every visible PDF page, including multiple QR parts on one page and pale
watermarks. QRed renders and scans the file locally, retains page images for
comparison, and uses the same signature checks as camera scans. Progress is
shown page by page; **Stop reading PDF** keeps seals already found. Opening
another PDF continues the collection. The completion message lists pages with
no readable seal or an unfinished scan. A valid seal authenticates its signed
contents, not every visible mark on the loaded PDF; compare the page below.

Choose **Private key file (offline)** to reuse a local signing identity. Open its `.txt` file or paste the private key; QRed derives the public key automatically. There is no separate public-key entry or derive button in the sealing form. You can still save the public key or select **Use public key to verify** on the same device. After scanning a locally signed seal, the verifier offers **Open issuer public key file** and rechecks collected seals when a key is imported. Obtain this file from the issuer through a trusted channel. Invalid files leave existing keys intact, and replacing a private key asks for confirmation.

If you accidentally select your own `qred-ed25519-private-key.txt` export while verifying, QRed derives its public key on your device and checks the collected seals with that public key. Only the public key is retained in the verifier, and a notice explains the conversion. Share only the public key with recipients. Renamed or unidentified files keep the public-key interpretation: QRed never retries a failed public key as a private seed. Recognized private-key files still have to match the seal's key identifier and signature.

The **Seal PDF** button in the QR scanner opens the PDF sealing section, scrolls to it and moves focus to the heading. In the sealing tool, choose **Private key (offline)** or one of the three individual **Authenticate with Google/Microsoft/Amazon login** buttons (not a dropdown). The selected method is highlighted, and methods confirmed unavailable are disabled. Selecting an account method and a PDF automatically prepares the PDF locally; choosing a method alone does not authenticate or upload anything.

QRed automatically prepares the PDF in the original browser tab. Once the document-specific short-lived account session is ready, the provider sign-in button appears. This avoids a blank `about:blank` popup while the original browser tab processes the PDF. Google and Microsoft use a native `<a target="_blank" rel="noopener noreferrer">` link to their verified sign-in URLs. Amazon first tries direct `window.open(finalUrl)` on the same user tap, then synchronously clears the new tab's `opener` before external content can load. If the browser blocks it, Amazon falls back to the native link. No provider pre-opens a blank popup while QRed prepares the PDF or uses delayed navigation. On phones, return to the original QRed tab after authenticating to finish the PDF; keep that tab open and do not navigate away. The prepared session expires after five minutes, and cancellation attempts to clear the encrypted session cookies. After the provider opens, **Check sign-in status** on the original tab can verify a pending, failed, or completed Worker session if the browser silently closed the provider tab. A successful Google or Amazon callback attempts to close its sign-in tab without requiring a window opener. If the browser blocks closure, use the callback's close button or switch back to the original QRed tab; never reload the original page. A failed sign-in callback stays visible with a sanitized reason. If the callback shows success but the original tab stays pending, the PDF is **not yet sealed**, and browser cookie isolation or another session handoff problem needs investigation. The PDF stays on the device; only unsalted page commitments are sent to the Worker.

When configured, **Google**, **Microsoft**, and **Amazon** sign-in let QRed attest the prepared document, provider account, profile name/email, and server time. Google retains its Gmail/Workspace eligibility rule. For the other providers, verifiers identify the email as provider-reported, not independently verified mailbox control. Each method uses encrypted, short-lived browser cookies without a database. Each document requires a connection to obtain its attestation; scanning works offline with the trusted authority keys built into the verifier. Providers are enabled independently: Microsoft uses a public SPA client ID with browser PKCE (no expiring client secret), while Google and Amazon require server-side secrets. [Setup, protocol and privacy details](docs/ACCOUNT_ATTESTATION.md).

There is no public-key text field in the verifier. Account seals select a bundled trusted authority key automatically using the key ID in the QR payload, so their verification needs no key-file import. An unknown authority remains unverified; a key supplied by the QR itself would not establish trust.

Key files contain one raw key as Base64URL or standard Base64, with or without padding. Surrounding whitespace and a UTF-8 BOM are accepted; files larger than 4 KB are rejected. The private key is a raw 32-byte Ed25519 seed; the public key is a raw 32-byte Ed25519 public key (43 encoded characters, optionally followed by `=`). PEM, SSH, hex, and expanded 64-byte private keys are not accepted. Because raw private and public keys have the same encoding, use the appropriate file control; QRed catches swapped files when they retain its saved filenames. For the private-key method, key generation, file reading, derivation, validation, and signing happen locally; user keys are never sent to a server or saved in browser storage.

The configured/default public key is for verification only. The sealing tool does not preload it because an unrelated private key cannot sign for it. A generated key proves control of that signing key, not an independently verified issuer identity.

## Check a printed document

The homepage groups **Camera** and **File** under **Check document**, with a separate
**Seal PDF** task. **File** accepts a PDF, photo, or saved scan ZIP. On mobile devices,
the group includes “Use airplane mode for extra security”; prepare the required
software and language resources before disconnecting. **About QRed** explains seals,
privacy, result limitations, and offline preparation.

These views use hash routes (`#/check`, `#/check/camera`, `#/seal`, and `#/about`) so
browser Back/Forward and deep links work with the cached homepage. Changing views
preserves the current document check, review decisions, chosen PDF, layout, and key
input in memory. Leaving a camera or retake view stops its camera and decoding work.
**Finish & clear** ends the current checking or sealing session; a sealing session's
private key and PDF are discarded when it is cleared. Documents and keys are not
added to browser storage or navigation history.

The camera retains its flashlight/flash fallback, framing selector, whole-page and
individual-seal modes, automatic/manual capture, cancel/retry controls, and scan-photo
ZIP download. Review retains page/reading navigation, retakes, original-page capture,
enlargement, summary, issuer-key import, and detailed seal results.

In **Seal PDF**, **Change layout** shows illustrated choices. **Watermarks**, with
extra seal pages when needed, remains the default. Separate seal pages are a primary
choice; footer and resizing choices are under **More layouts**. Account buttons retain
their provider icons and direct sign-in flow; the private-key method remains last.

On the homepage, choose **Camera** under **Check document** and allow camera access.
The standalone `verify.htm` page retains its **Check document** button.
QRed prepares its local English text reader before opening the camera. Frame each
whole page upright, in good light, against a contrasting background. QRed requests
3840×2880 camera detail where available; lower resolutions remain supported. It detects
the paper edges and requests the photo once three or more sharp previews span
300 ms. A little hand movement is fine while all four corners stay in view. Four fixed corners have
the proportions of US Letter paper (8.5:11); align the sheet within them. They
stay still as edge detection and guidance change. Live guidance explains when to move back, move closer, or wait for
focus. These are capture heuristics, not proof of document completeness or text
legibility. A sharp photograph of poorly printed, covered, or missing text still
proceeds to comparison. The same temporary frame is used for seal
recovery and printed-text comparison; no photograph needs to be saved or selected
from the phone's gallery. Frames are not stacked, enhanced, or cropped to create
the retained evidence image. Only one frame is in flight; it stays unchanged
until its seal result is associated with it.

Seal recovery first tries a small preview, then a perspective-corrected working
copy calibrated to the QR's printed corner and alignment patterns. Dark text is
missing QR evidence, resolved only by QR parity; the recovered payload still
requires signature verification. The original photograph supplies text comparison.
QRed gives each captured or selected photo up to 60 seconds to recover its seals.
The scanner reports the current step, returns as soon as recovery finishes, and
can be cancelled. Printed-text recognition runs separately after recovery.

Use **Capture now** on either verifier if the edges cannot be detected or
automatic capture will not settle. This overrides the automatic capture
conditions, not signature verification. Retakes use the same automatic capture
and manual fallback. Physical phone/print trials are still needed to tune the
capture thresholds across cameras, lighting, backgrounds, and paper conditions.

Once the camera returns the photo, **Photo captured. You can move your phone.**
appears while QRed opens the image. Recovery continues on that same retained frame, so movement
after the message cannot change the photograph being checked. Capture can still
be cancelled, and an unreadable seal prompts another attempt. Text recognition
shows its reported percentage while reading; additional processing remains
indeterminate until a result is ready. No percentage is advanced by a timer.
The hold is only the capture-readiness delay, not total verification time.
Document scanning tries a small watermark preview first, then keeps the larger
and original-resolution recovery paths for difficult seals. Manual capture also
tries an ordinary footer code before exhaustive page alignment. Image preparation
and recognition run in background workers so the controls remain available.

After collection, every captured page with authenticated signed text is checked
automatically, one at a time. **Check this page now** stops scanning and checks a
partial collection without requiring the rest of the document. Other pages remain
explicitly unchecked. Page buttons retain their individual results, and the first
reading that needs review opens automatically. A valid seal is labelled **Seal
authenticated**, separately from the printed-text result.

The photographed page appears above the detailed readings. Use the page buttons
to move through a document and select a marked word or step through differences.
The photo fits the screen initially. Zoom in to pan around fine print.
The review count includes only readings that still need a decision. When a clear
close-up resolves a first-pass OCR error against the signed wording, QRed drops
that finding. If only punctuation remains unclear, the review shows that
punctuation. Unresolved amounts, dates and additional wording still need review.

Differences show the signed wording, the independently recognized wording, and a
magnified photo region where a reliable location is available. Red highlights mark
different/extra readings; amber marks uncertainty. Matching-word highlights are
optional. Missing text is listed without inventing a photo location. **Retake this
page** uses QRed's browser camera. It reads the seal again and only replaces the
superseded capture and result if its bytes match the authenticated page collection.
An unreadable seal or another page leaves the previous check intact.

This is OCR-assisted text comparison, not authentication of every pixel,
handwriting, images, or layout. OCR can miss or misread text, even confidently.
Check important numbers and unmarked areas. Blur, skew, columns, watermark seals,
and QRed's added captions can affect recognition. If the original yields no text,
a contrast-assisted reading can recover dark text over a pale watermark. Such a
reading always needs visual review: pale writing may also have disappeared from
that working copy. The original photo remains available. Navigation captions
beside decoded QRed codes (including a visible q/g OCR ambiguity) and readings inside those codes are shown
separately as markings to inspect, never silently treated as authenticated text.
Additional wording and the same caption elsewhere remain part of the comparison.
Case, punctuation, numbers,
signs, and repeated words are preserved; only whitespace and canonical Unicode
composition are ignored. The reader never receives the signed text as a recognition
hint. Confidence is a review heuristic, not a probability of authenticity.
The reader uses local adaptive thresholding on the original photo to avoid
mistaking a pale watermark background for lettering. It still compares faint
additions and missing text; the authenticated wording is never used to choose a
recognition result.

**Compare the signed visual reference** opens the optional lossy grayscale
reference and signed line locations for manual inspection. Image-only and blank
pages do not receive an automatic image-match verdict. Fine details, colors,
handwriting, and face substitutions may be lost in the reference. Retakes use the
same temporary browser-camera flow. Existing PDF and image inputs remain available
as secondary entry points.

Photo scans show the current local processing step, elapsed time, and time in
that step, including camera captures, chosen photos, and retakes. The indicator
is indeterminate: decoder steps are attempts, not a percentage complete. Timing
continues while a worker is busy; cancellation or a new photo clears the old
attempt. These fixed step names and timings stay in the current browser session.

**Finish & clear** ends the check, stops the camera and OCR worker, revokes image
URLs, and releases captured images, recognized words, signed contents, and results.
Late asynchronous results cannot restore a cleared check. Navigating away also
ends the check; refreshing does not restore document history. The screen confirms “Check cleared. Camera off.” Start another check
from the cleared screen. QRed does not upload this data, save it to the photo
library, or write it to persistent browser storage. This is application-level
cleanup, not a promise of forensic erasure from the browser or operating system.

Only public application resources and the English OCR model are cached for offline
use. **Prepare for offline checking** can preload the text reader before entering
airplane mode or opening an existing file. Keep the tab open. Captures are bounded
to one image per page, 16 images / 32 MiB total, with four encodings in flight and
six megapixels per image. Evicted images are explicitly marked as needing a new
capture. Synthetic tests cover changed words on page 2, retakes, partial collection,
clear/cancellation races, and network/persistent-storage behavior. Physical phone
and printer trials remain necessary for optical accuracy and usability.

## Run tests

```bash
cd frontend
npm ci
npm run lint
npm test          # Unit tests and rendered PDF regressions
npm run build
npm exec vite preview -- --host 127.0.0.1 --port 3000
# In another terminal, from the repository root:
pip install -r requirements.txt
python -m playwright install chromium
QRED_BASE_URL=http://localhost:3000 pytest -v
```

With the production build served at `QRED_BASE_URL` (default `http://localhost:3000`),
`tests/test_network_privacy.py` checks both a connected browser with outgoing
requests blocked and a browser set offline. It keeps the real service worker
enabled, warms PDF resources with a disposable document, then requires zero
HTTP or WebSocket attempts while generating/opening/saving keys, stamping
and saving a PDF, and verifying seal text and QR image pixels. Loading permits
only same-origin GETs for known build files and the default public key. Probe
requests verify that the guard catches page and service-worker traffic.
`tests/test_photo_ocr_accuracy.py` and the photo workflow suites additionally load the real English OCR engine,
then compares matching, altered, incomplete, and blank synthetic page images on
both verifier routes with networking blocked or offline. It checks highlighted
image coordinates and rejects missing model resources with a recoverable error.
`tests/test_capture_performance.py` measures automatic capture and text comparison
on a clear 1440×1920 synthetic page after reader preparation. It guards against
the former long seal-retry sequence and main-thread image-processing stalls on
both verifier routes. These CI limits are regression checks, not physical-phone
performance guarantees; model startup and harder pages take additional time.
This covers the tested workflows after their resources load; first-use assets,
page reloads, and device-wide traffic are outside that assertion.

All committed regression cases run by default. Required files and dependencies
must be present; there are no optional temporary-path tests. The
[fixture guide](tests/fixtures/README.md) maps the former skipped cases to their
active replacements and records JPEG provenance. Real print/camera validation
still needs a documented physical capture; simulated JPEG compression is tested
separately.

## Shared workflow modules

- `sealFormat.js` defines binary envelope sizes; `sealBudget.js` owns QR capacity
  and the four-code PDF limit. Evidence planning and final sealing use the same
  compression selection in `sealCompression.js`.
- `pdfClientSeal.js` prepares and signs page evidence. `pdf/renderSealedPdf.js`
  places completed seals and checks watermark recovery, retrying with footers
  without changing or signing the page evidence again.
- `verifier/verificationSession.js` owns collected seals, verification revisions,
  ordering and progress for both verifier screens. Resetting, adding seals, or
  starting a new key check invalidates older asynchronous results.
- `qr/cameraSession.js` owns stream cleanup and the throttled decode loop, including
  camera requests that resolve after scanning has stopped.
- `tests/browser_helpers.py` provides real production download checks, offline
  resource readiness and the HTTP/WebSocket guard. Browser tests use synthetic
  documents and ordinary pytest discovery; no retired Python backend is needed.

## Deploy to Cloudflare

```bash
cd frontend
npm run build:pages
```

The build outputs static assets to `frontend/build/` and copies the Worker to `frontend/build/_worker.js`. Deploy the `build` directory as a Cloudflare Pages project.


# Production deployment for qred.org

The production verifier is expected to be served by Cloudflare Pages at `https://qred.org/verify.htm`. The repository root now includes Cloudflare Pages config and npm build scripts so Cloudflare can publish the frontend even when the project is connected from the repository root. Do not use GoDaddy URL forwarding as the primary production mechanism: forwarding can change the browser-visible URL, introduce redirect dependencies, and does not prove that `/verify.htm` is being served directly by the Cloudflare Pages deployment with Cloudflare-managed TLS.

## Cloudflare Pages build settings

Configure the Cloudflare Pages project with these settings:

| Setting | Value |
| --- | --- |
| Project root / root directory | `frontend` |
| Build command | `npm ci && npm run build:pages` |
| Build output directory | `build` |
| Deploy command, if the Cloudflare UI requires one | `npm ci && npm run build:pages` |
| Production URL expectation | `https://qred.org/verify.htm` |

Use `npm ci && npm run build:pages` after setting the project root to `frontend`, where `package.json` and `package-lock.json` live. The `build:pages` script builds the static frontend and copies `frontend/worker/index.js` to `build/_worker.js`, which is required for Cloudflare Pages to run the `/api/*` Worker routes in production. If Cloudflare runs from the repository root, use the root `npm run build` script and publish `frontend/build`; the root `wrangler.jsonc` declares that Pages output directory. If the UI requires manual settings instead, use `cd frontend && npm ci && npm run build:pages` and set the build output directory to `frontend/build`.

The frontend supports Cloudflare Pages or Workers with static assets. `frontend/worker/index.js` serves the public-key API and optional account authentication/attestation endpoints. PDF processing and QR generation stay in the browser. Local signatures use user-held keys; Account attestations use a separate QRed authority secret in the Worker. The server never returns that secret or receives user private keys. Each account provider remains disabled until its [configuration](docs/ACCOUNT_ATTESTATION.md) is complete.

Optional Worker variables for a custom public key are:

| Variable | Purpose |
| --- | --- |
| `QRED_DEFAULT_PUBLIC_KEY` | Base64URL-encoded Ed25519 public key. |
| `QRED_DEFAULT_KEY_ID` | Optional key ID. If omitted, the Worker derives it from `QRED_DEFAULT_PUBLIC_KEY`. |

Local signers generate a pair in the browser or open their private key file. Account signers authenticate with a configured provider instead; the Worker signs using its dedicated authority secret.

## Cloudflare Pages custom domains

1. Open the Cloudflare Pages project that builds and deploys the QRed verifier.
2. Add `qred.org` as a Pages custom domain. This is the required apex production hostname.
3. Add `www.qred.org` as an additional Pages custom domain if the site should support both the apex domain and `www`.
4. Wait for Cloudflare Pages to show the custom domain as active and for the TLS certificate status to become valid before publishing QR codes that point at the hostname.

## DNS configuration

Use one of these DNS approaches; prefer Cloudflare nameserver delegation when possible.

### Recommended: delegate DNS to Cloudflare

1. In Cloudflare, add `qred.org` as a zone if it is not already present.
2. Copy the two Cloudflare nameservers assigned to the zone.
3. In GoDaddy, replace the domain's existing nameservers with the Cloudflare nameservers. Do not configure GoDaddy domain forwarding for production traffic.
4. In the Cloudflare zone, let Cloudflare Pages create the required records for the Pages custom domains, or create the records Cloudflare Pages requests during custom-domain setup.
5. Confirm that `qred.org` and, if enabled, `www.qred.org` are proxied through Cloudflare and attached to the Pages project.

### Alternative: keep DNS at GoDaddy

If the domain must continue using GoDaddy DNS, do not use GoDaddy forwarding as the main deployment path. Instead, create the exact DNS records that Cloudflare Pages displays during custom-domain setup. Cloudflare Pages commonly asks for a CNAME for a subdomain such as `www.qred.org`; apex-domain requirements can vary by account and Cloudflare setup, so use the current values shown in the Pages custom-domain wizard rather than guessing.

After records are created in GoDaddy, return to Cloudflare Pages and verify that both the DNS check and the certificate issuance check pass for every configured custom domain.

## Post-deploy smoke test checklist

Before considering production deployment complete, verify all of the following:

- The homepage loads successfully at `https://qred.org/`.
- The verifier route loads successfully at `https://qred.org/verify.htm`.
- The scanner recovers binary seal messages from QR images, collects all chunks, and verifies locally against the selected issuer public key.
- Generated payload QR codes contain standard binary messages. QRed interprets those bytes as signed document records; separate navigation codes open `https://qred.org/`.

A quick HTTP check for the required verifier route is:

```bash
curl -I https://qred.org/verify.htm
```

The response should resolve directly on `https://qred.org/verify.htm`, present a valid TLS certificate, and return a successful HTTP status from the Cloudflare Pages deployment. If `www.qred.org` is enabled, also verify the intended `www` behavior, for example:

```bash
curl -I https://www.qred.org/verify.htm
```

## Bootstrap URL and verifier route

QRed payload QR codes encode only the binary seal record in a standard byte segment, with ordinary terminator and padding bytes. They do not contain a bootstrap URL or data hidden after the terminator. The navigation QR opens `https://qred.org/` from the first footer, a readable watermark, or an appended seal sheet. The `/verify.htm` path remains a human-facing verifier route. Retired padding-format QR images must be re-sealed; deploy the stamper and all verifier routes together and refresh saved offline copies.

# Motivation

Many documents are distributed in printed form and may be photocopied, scanned, emailed, faxed, or manually altered. While digital signatures are well understood in electronic documents, there is no widely adopted method for making printed documents self-verifying.

QRed bridges the gap between physical and digital documents by embedding a signed representation of the document directly on the page.

Recipients can check the signature on the embedded evidence using a trusted
key, then compare that evidence with the visible document. A valid signature
alone does not establish that the paper matches the evidence or that the signer
has legal identity or organizational authority.

# How It Works

1. The browser extracts canonical text and optional page evidence, or creates a visual/blank-page reference when no text is available.
2. A local Ed25519 key signs the evidence and metadata, or an online account attestation binds a page commitment to provider identity and server time.
3. Automatic encoding compares plaintext with zlib, choosing fewer QR codes and then fewer payload bytes; gzip is a fallback. Compression is reversible, not encryption.
4. The binary record is placed in ordinary QR byte segments, split into numbered chunks when needed. Printed seals contain no document URL or hidden padding data.
5. A separate first-page navigation QR is required in footer layouts and optional on watermarks. Seal sheets also carry the verifier address and navigation QR.
6. The recipient opens qred.org and reads the seals with its camera, photo or PDF scanner.
7. The verifier reconstructs the record, decompresses it when needed and checks the signature against a trusted key.
8. The recipient compares recovered signed text and visual evidence with the document. OCR assists this comparison but does not authenticate every visible detail.

# Design Goals

- No dedicated mobile application required.
- Works with standard smartphone cameras.
- Offline verification after payload acquisition.
- Open and interoperable format.
- Resistant to casual document tampering.
- Supports multi-page and high-content documents.
- Binds sealed PDF pages with signed page positions and a shared document Merkle root so swapped-in pages can be detected.
- Support evaluation for records workflows without claiming regulatory approval or suitability for a particular organization.

# Non-Goals

QRed is not intended to:

- Replace PKI infrastructure.
- Guarantee document authenticity without a trusted issuer.
- Prevent unauthorized copying of documents.
- Encrypt embedded contents or prevent anyone with a copy from decoding them.

# Example Use Cases

These are possible evaluation scenarios, not endorsements for regulated use:

- Criminal history reports
- Background check summaries
- Licenses and certifications
- Academic transcripts
- Court documents
- Employment verification letters
- Insurance documents
- Government notices

# Architecture

A typical QRed document contains:

- A separate navigation QR on the first page where supported, plus a printed verifier address
- One or more payload QR codes
- A digitally signed document payload

The navigation QR launches the verifier web application and contains no document data.

A standard QR decoder can recover the binary seal message. QRed interprets that message to reconstruct and verify the document; generic camera apps may not display binary data usefully. Use the separate navigation code or printed qred.org address to open the verifier.

# Security Model

QRed relies on public key cryptography.

Each issuing authority maintains a signing key pair:

- Private key: used to sign document payloads. Must be generated and stored securely by the issuer — never uploaded to any server.
- Public key: used by the verifier to validate signatures. This is the only key that may be served from the server (e.g., via `/api/keys/default`).

**User private keys and original document contents stay on the device.** Local signing and verification work offline after resources are loaded. Optional account sealing sends deterministic, unsalted page commitments and account details to QRed; these commitments are document-related metadata, not anonymized data. The server holds its own authority signing key as a secret and never sends it to clients. Its public trust anchors are bundled in the verifier; unknown account-attestation authorities remain unverified. See [the attestation privacy and trust model](docs/ACCOUNT_ATTESTATION.md).

Public demo keys in test fixtures prove no issuer identity. The sealing tool does
not preload a demo private key. Generate or import your own key, or choose a
configured account provider.

Changing signed content or authenticated v3/v4 metadata invalidates the signature. A
recipient must also compare that recovered text with the visible document;
changing the paper while leaving its QR unchanged does not alter the QR's
signature. Optional visual references and line coordinates are authenticated as
stored, but they are lossy evidence, not a guarantee of exact page appearance.
Critical image details and photo substitutions may not be distinguishable.

# Status

QRed is currently an experimental specification and reference implementation.

The format, payload structure, chunking rules, compression algorithms, and verification workflow may evolve as the project matures. See [the compression transport specification](docs/GZIP_SEALS.md) for the current binary framing, size limits, and deployment requirements.

# License

QRed's reference implementation is now offered under the
[PolyForm Noncommercial License 1.0.0](LICENSE): noncommercial use,
modification, and redistribution are permitted, but the license does not
grant rights for commercial use. QRed remains publicly inspectable and
source-available, but is no longer open-source software as defined by the
Open Source Initiative. For commercial licensing, contact the project
maintainer.

**Prior rights remain:** Code distributed in earlier QRed versions under
Apache License 2.0 remains usable under the permissions already granted
by that license; changing the current repository license does not revoke
those grants. Third-party components retain their own licenses and notices.
Any patents covered by the current license grant are limited to claims
the respective licensor can license, not blanket permission from unrelated
patent holders. See [licensing and QR compatibility](docs/LICENSING_AND_COMPATIBILITY.md).

Ordinary QR byte encoding does not make the experimental rectangular watermark
geometry JIS/ISO conformant. QRed does not claim patent clearance or separate
DENSO permission for those variations. See [licensing and QR compatibility](docs/LICENSING_AND_COMPATIBILITY.md),
the [Privacy Policy](https://qred.org/privacy.html), [Terms](https://qred.org/terms.html),
and [Security & architecture](https://qred.org/security.html).

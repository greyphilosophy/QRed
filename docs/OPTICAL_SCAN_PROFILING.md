# PDF optical scanning: phase measurements and bounded raster reuse

Analysis of the existing 18-case synthetic acceptance suite found approximately 199 seconds spent scanning PDFs, compared with about 35 seconds on independent verification OCR, in the successful CI run at https://github.com/greyphilosophy/QRed/actions/runs/47487217857.

To locate the slowest optical work without removing any recovery paths, scanPdfPage and scanPdfSeals now accept an **optional** onTiming({stage,milliseconds}) callback. Fixed stage labels distinguish PDF page rendering, full-page optical scanning, footer-region location, footer-symbol decoding, page-aligned recovery, and the historical QR-region fallback. They carry no page numbers, pixel data, OCR text, file names, QR payloads, or keys. Only the fictional test harness opts into recording these stages. Substage timings overlap the enclosing optical-pdf-scan measurement, so do not add those totals together.

Some PDFs contain appended QRed seal sheets after otherwise unsealed original pages. Previously, scanPdfSeals could render such an original once during optical discovery and again when the appended sheet referenced its authenticated image. It now holds up to **two** such original rasters in a **16 MiB**, RAM-only FIFO cache when an onOriginalPage callback is requested. If an image is too large or has been evicted, the original render path remains unchanged. No pixels are downsampled or written to a new cache on disk; the cache only lives for that scan call.

Crucially, this PR does **not** omit a single optical decode attempt, relax QR authentication, modify original-page OCR, change any deadline, or trust metadata instead of printed pixels. It first introduces observability and a narrow, independent optimization. Regression coverage includes the byte/page memory limits and a real appended-sheet round trip with full-resolution source-image recovery; other existing watermark, black-banner, unaltered/altered content, privacy and incomplete-sheet gates remain mandatory.

Use measured post-PR stage distributions to decide whether the next optimization should target page-aligned, footer-symbol, or legacy QR recovery. Performance claims require complete successful CI runs; eliminating redundant rendering alone may not materially change a suite dominated by QR recovery.
## Focused OCR-test acceleration

The fictional sealing-to-OCR acceptance harness now opts out of the expensive
historical **generic QR-region fallback** after attempting the real footer and
page-aligned recovery paths. This bypass is guarded by Vite's test mode and is
inert in the production build; default document verification still tries every
legacy recovery method unchanged.

The existing PDF scanner tests continue running the generic QR fallback and
assert its use on conventional off-center QR seals. A new negative-control test
shows that the accelerated OCR-only scan intentionally does **not** recover
those conventional codes. All 18 OCR acceptance assertions must still pass,
including independent real-pixel OCR and detection of deliberately changed
documents; their seals are recovered optically and authenticated, never supplied
from signed-text hints.

The artifact profile records `pdf-test-only-legacy-qr-skipped` as an explicit
fixed-name event to distinguish focused OCR tests from full scanner coverage.
Do not use the bypass in other browser or scanner suites. No production scan
option or user-visible verification behavior is changed.
